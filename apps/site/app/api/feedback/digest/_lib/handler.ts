import { createHash, timingSafeEqual } from "node:crypto";
import { apiError, apiNotFound } from "../../../../../lib/api-error";
import { errorInfo, withWideEvent, type WideEvent } from "../../../../../lib/log";
import {
  aggregateWeeklyDigest,
  isEmptyDigest,
  type DigestCounts,
  type WeeklyDigestData,
} from "./aggregate";
import { loadDigestBatch, openDigestBucket, type DigestBucket } from "./r2";
import { createDigestSender, digestEmailConfigProblems, type DigestSender } from "./send";
import {
  DIGEST_CUTOFF_LAG_MS,
  hasDigestStateChanged,
  loadDigestState,
  saveDigestState,
  type DigestState,
  type LoadedDigestState,
} from "./state";
import { summarizeDigest } from "./summarize";

export const DIGEST_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

type DigestEnv = Readonly<Record<string, string | undefined>>;

export type DigestDependencies = {
  readonly cronSecret: string | undefined;
  readonly store: () => DigestBucket | null;
  readonly summarize: (digest: WeeklyDigestData) => Promise<string>;
  readonly sender: () => DigestSender | null;
  readonly emailConfigProblems?: () => readonly string[];
  readonly now?: () => number;
};

function sha256Bytes(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function authorizedCron(secret: string | undefined, request: Request): boolean {
  const trimmed = secret?.trim();

  if (!trimmed) return false;
  const expected = sha256Bytes(`Bearer ${trimmed}`);
  const actual = sha256Bytes(request.headers.get("authorization") ?? "");

  return timingSafeEqual(actual, expected);
}

function digestUnavailable(code: string, message: string): Response {
  return apiError({
    status: 503,
    code,
    error: message,
    fix: "Check the weekly Feedback digest configuration and provider health, then retry.",
  });
}

type DigestResponseBody =
  | { readonly sent: false; readonly reason: "empty_week"; readonly counts: DigestCounts }
  | { readonly sent: true; readonly counts: DigestCounts };

function okJson(body: DigestResponseBody): Response {
  return Response.json(body, { status: 200, headers: { "Cache-Control": "no-store" } });
}

async function readDigestWindow(store: DigestBucket, nowMs: number) {
  const loadedState = await loadDigestState(store);
  const cutoffMs = nowMs - DIGEST_CUTOFF_LAG_MS;

  const windowStartMs = loadedState
    ? Date.parse(loadedState.state.watermarkIso)
    : cutoffMs - DIGEST_WINDOW_MS;

  const windowEndMs = Math.max(windowStartMs, cutoffMs);

  const batch = await loadDigestBatch(
    store,
    windowStartMs,
    windowEndMs,
    loadedState?.state.pending ?? [],
    nowMs
  );

  const digest = aggregateWeeklyDigest(batch.ready, windowStartMs, windowEndMs);

  const nextState: DigestState = {
    schemaVersion: 1,
    watermarkIso: new Date(windowEndMs).toISOString(),
    pending: batch.pending,
    updatedAt: new Date(nowMs).toISOString(),
  };

  return { loadedState, batch, digest, nextState };
}

async function persistDigestState(
  store: DigestBucket,
  loadedState: LoadedDigestState | null,
  nextState: DigestState,
  event: WideEvent
): Promise<Response | null> {
  if (!hasDigestStateChanged(loadedState?.state ?? null, nextState)) return null;

  try {
    const saved = await saveDigestState(store, nextState, loadedState?.etag ?? null);

    if (!saved) event.state_conflict = true;

    return null;
  } catch (error) {
    event.failure = "state_write_failed";
    event.error = errorInfo(error);

    return digestUnavailable("digest_state_failed", "Could not persist digest watermark to R2.");
  }
}

export function createFeedbackDigestHandler(deps: DigestDependencies) {
  const now = deps.now ?? Date.now;

  return async (request: Request, event: WideEvent): Promise<Response> => {
    if (!authorizedCron(deps.cronSecret, request)) {
      event.rejection = "unauthorized";

      return apiNotFound();
    }

    const store = deps.store();

    if (!store) {
      event.failure = "storage_unconfigured";

      return digestUnavailable("digest_unconfigured", "Feedback digest storage is not configured.");
    }

    let loaded: Awaited<ReturnType<typeof readDigestWindow>>;

    try {
      loaded = await readDigestWindow(store, now());
    } catch (error) {
      event.failure = "storage_read_failed";
      event.error = errorInfo(error);

      return digestUnavailable("digest_read_failed", "Could not read Feedback records from R2.");
    }

    const { digest, batch, loadedState, nextState } = loaded;

    event.feedback_count = digest.counts.feedback;
    event.issues_filed = digest.counts.issuesFiled;
    event.duplicates = digest.counts.duplicates;
    event.praise_and_other = digest.counts.praiseAndOther;
    event.pending_count = batch.pending.length;

    if (isEmptyDigest(digest)) {
      const stateError = await persistDigestState(store, loadedState, nextState, event);

      if (stateError) return stateError;
      event.digest_outcome = "skipped_empty";

      return okJson({ sent: false, reason: "empty_week", counts: digest.counts });
    }

    const sender = deps.sender();

    if (!sender) {
      event.failure = "email_unconfigured";
      event.missing_config = deps.emailConfigProblems?.() ?? [];

      return digestUnavailable("digest_unconfigured", "Feedback digest email is not configured.");
    }

    let summary: string;

    try {
      summary = await deps.summarize(digest);
    } catch (error) {
      event.failure = "summary_failed";
      event.error = errorInfo(error);

      return digestUnavailable("digest_summary_failed", "Could not generate the digest summary.");
    }

    try {
      await sender.send(digest, summary);
    } catch (error) {
      event.failure = "send_failed";
      event.error = errorInfo(error);

      return digestUnavailable("digest_send_failed", "Could not send the digest email.");
    }

    const stateError = await persistDigestState(store, loadedState, nextState, event);

    if (stateError) return stateError;
    event.digest_outcome = "sent";

    return okJson({ sent: true, counts: digest.counts });
  };
}

export function createFeedbackDigestRoute(env: DigestEnv = process.env) {
  const handle = createFeedbackDigestHandler({
    cronSecret: env.CRON_SECRET,
    store: () => openDigestBucket(env),
    summarize: (digest) => summarizeDigest(digest, { env }),
    sender: () => createDigestSender(env),
    emailConfigProblems: () => digestEmailConfigProblems(env),
  });

  return withWideEvent("/api/feedback/digest", (request, event) => handle(request, event), { env });
}

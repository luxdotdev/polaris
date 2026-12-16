import { createHash, timingSafeEqual } from "node:crypto";
import type { AxiomQueryConfig } from "@polaris/telemetry/query";
import { apiNotFound } from "../../../../../lib/api-error";
import type { Fetcher } from "../../../telemetry/v1/_lib/http";
import { createReleasedVersions } from "../../../telemetry/v1/_lib/releases";
import { upstashTelemetry } from "../../../telemetry/v1/_lib/store";
import { unavailable } from "../../v1/_lib/http";
import { createAxiomCrashSource, previousUtcDay } from "./axiom";
import { linearCrashTracker } from "./linear";
import { syncDailyCrashes, type CrashSyncResult } from "./sync";

type Env = Readonly<Record<string, string | undefined>>;

const sha256Digest = (value: string) => createHash("sha256").update(value).digest();

/** Protects the crash cron with constant-time `Authorization: Bearer <CRON_SECRET>` verification. */
export function crashCronRoute(
  secret: string | undefined,
  run: () => Promise<CrashSyncResult | null>
) {
  const expected = secret ? sha256Digest(`Bearer ${secret}`) : null;

  return async (request: Request) => {
    if (expected === null) return apiNotFound();
    const actual = sha256Digest(request.headers.get("authorization") ?? "");

    if (!timingSafeEqual(actual, expected)) return apiNotFound();

    try {
      const result = await run();

      if (result === null) return unavailable();

      return Response.json(result, { status: 200, headers: { "cache-control": "no-store" } });
    } catch {
      return unavailable();
    }
  };
}

type AxiomConfigDraft = { -readonly [K in keyof AxiomQueryConfig]: AxiomQueryConfig[K] };

function axiomCrashConfig(env: Env, fetcher: Fetcher): AxiomQueryConfig | null {
  const token = env.TELEMETRY_AXIOM_QUERY_TOKEN?.trim();

  if (!token) return null;
  const dataset = env.TELEMETRY_AXIOM_CRASH_DATASET?.trim() || "telemetry-crashes";
  const domain = env.AXIOM_QUERY_DOMAIN?.trim();
  const orgId = env.AXIOM_ORG_ID?.trim();
  const config: AxiomConfigDraft = { token, dataset, fetch: fetcher };

  if (domain) config.domain = domain;

  if (orgId) config.orgId = orgId;

  return config;
}

function releaseHistoryChecker(env: Env, fetcher: Fetcher, now: () => number) {
  const url = (env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN)?.trim();

  if (!url?.startsWith("https://") || !token) return null;

  const store = upstashTelemetry({
    url,
    token,
    sourceSecret: "",
    vercel: env.VERCEL === "1",
    now,
    fetcher,
  });

  return createReleasedVersions(store.releaseHistory, {
    fetcher,
    token: env.GITHUB_TOKEN?.trim(),
    now,
  }).has;
}

/** Builds the daily Vercel cron handler for Diagnostics crashes without Feedback (ENG-1674). */
export function createCrashCron(env: Env, fetcher: Fetcher = fetch, now = Date.now) {
  const axiom = axiomCrashConfig(env, fetcher);
  const isReleased = releaseHistoryChecker(env, fetcher, now);

  const hasLinear = Boolean(
    env.FEEDBACK_LINEAR_CLIENT_ID?.trim() && env.FEEDBACK_LINEAR_CLIENT_SECRET?.trim()
  );

  return crashCronRoute(env.CRON_SECRET?.trim(), async () => {
    if (!axiom || !isReleased || !hasLinear) return null;

    return syncDailyCrashes({
      day: previousUtcDay(now()),
      crashes: createAxiomCrashSource(axiom),
      isReleased,
      tracker: linearCrashTracker(),
    });
  });
}

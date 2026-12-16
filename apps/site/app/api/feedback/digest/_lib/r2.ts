import {
  FEEDBACK_RETENTION_DAYS,
  decodeFeedbackRecordJson,
  type FeedbackRecord,
} from "@polaris/feedback";
import { feedbackBucket, type FeedbackListBucket } from "../../_lib/store";
import {
  DIGEST_PENDING_MAX_AGE_MS,
  DIGEST_PENDING_MAX_ITEMS,
  type PendingDigestEntry,
} from "./state";

const DAY_MS = 24 * 60 * 60 * 1000;

const READ_CONCURRENCY = 16;

const RECORD_KEY_RE = /^feedback\/v1\/\d{4}\/\d{2}\/\d{2}\/[a-zA-Z0-9_-]+\.json$/;

export type DigestBucket = Pick<FeedbackListBucket, "get" | "put" | "list">;

export type LoadedDigestBatch = {
  readonly ready: readonly FeedbackRecord[];
  readonly pending: readonly PendingDigestEntry[];
};

/** UTC `feedback/v1/YYYY/MM/DD/` prefixes covering `[windowStartMs, windowEndMs]`. */
export function utcDayPrefixes(windowStartMs: number, windowEndMs: number): readonly string[] {
  const prefixes: string[] = [];

  const startDay = Date.UTC(
    new Date(windowStartMs).getUTCFullYear(),
    new Date(windowStartMs).getUTCMonth(),
    new Date(windowStartMs).getUTCDate()
  );

  const endDay = Date.UTC(
    new Date(windowEndMs).getUTCFullYear(),
    new Date(windowEndMs).getUTCMonth(),
    new Date(windowEndMs).getUTCDate()
  );

  for (let day = startDay; day <= endDay; day += DAY_MS) {
    const d = new Date(day);
    const yyyy = String(d.getUTCFullYear()).padStart(4, "0");
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");

    prefixes.push(`feedback/v1/${yyyy}/${mm}/${dd}/`);
  }

  return prefixes;
}

/** Opens S1's shared Feedback R2 bucket, returning `null` when storage env is not configured. */
export function openDigestBucket(
  env: Readonly<Record<string, string | undefined>> = process.env
): DigestBucket | null {
  try {
    return feedbackBucket(env);
  } catch {
    return null;
  }
}

async function listWindowKeys(
  bucket: DigestBucket,
  windowStartMs: number,
  windowEndMs: number
): Promise<readonly string[]> {
  const keySet = new Set<string>();

  for (const prefix of utcDayPrefixes(windowStartMs, windowEndMs)) {
    for (const key of await bucket.list(prefix)) {
      if (RECORD_KEY_RE.test(key)) keySet.add(key);
    }
  }

  return [...keySet];
}

function parseNonExpiredRecord(text: string | null, nowMs: number): FeedbackRecord | null {
  if (text === null) return null;
  const record = decodeFeedbackRecordJson(text);

  return Date.parse(record.expiresAt) <= nowMs ? null : record;
}

function comparePending(a: PendingDigestEntry, b: PendingDigestEntry): number {
  if (a.receivedAt !== b.receivedAt) return b.receivedAt.localeCompare(a.receivedAt);

  return a.id.localeCompare(b.id);
}

async function fetchObjects(bucket: DigestBucket, keys: readonly string[]) {
  const entries: Array<{ readonly key: string; readonly text: string | null }> = [];

  for (let i = 0; i < keys.length; i += READ_CONCURRENCY) {
    const batch = keys.slice(i, i + READ_CONCURRENCY);
    const objects = await Promise.all(batch.map((key) => bucket.get(key)));

    for (let j = 0; j < batch.length; j++) {
      const key = batch[j];

      if (key !== undefined) entries.push({ key, text: objects[j]?.text ?? null });
    }
  }

  return entries;
}

/** Loads non-expired Feedback records received inside `[windowStartMs, windowEndMs)`. */
export async function loadWeekRecords(
  bucket: DigestBucket,
  windowStartMs: number,
  windowEndMs: number,
  nowMs: number = windowEndMs
): Promise<readonly FeedbackRecord[]> {
  if (windowEndMs <= windowStartMs) return [];
  const keys = await listWindowKeys(bucket, windowStartMs, windowEndMs);
  const objects = await fetchObjects(bucket, keys);
  const records: FeedbackRecord[] = [];

  for (const { text } of objects) {
    const record = parseNonExpiredRecord(text, nowMs);

    if (!record) continue;
    const receivedMs = Date.parse(record.receivedAt);

    if (receivedMs >= windowStartMs && receivedMs < windowEndMs) records.push(record);
  }

  return records;
}

/**
 * Loads non-expired records in `[windowStartMs, windowEndMs)` plus carried-forward pending keys,
 * splitting already-triaged records from still-`received` items to carry into the next run.
 */
export async function loadDigestBatch(
  bucket: DigestBucket,
  windowStartMs: number,
  windowEndMs: number,
  priorPending: readonly PendingDigestEntry[],
  nowMs: number
): Promise<LoadedDigestBatch> {
  const scanStartMs = Math.max(windowStartMs, nowMs - FEEDBACK_RETENTION_DAYS * DAY_MS);

  const windowKeys =
    windowEndMs > scanStartMs ? await listWindowKeys(bucket, scanStartMs, windowEndMs) : [];

  const pendingKeySet = new Set(priorPending.map((entry) => entry.key));
  const allKeys = [...new Set([...windowKeys, ...pendingKeySet])];
  const objects = await fetchObjects(bucket, allKeys);
  const seenIds = new Set<string>();
  const ready: FeedbackRecord[] = [];
  const pending: PendingDigestEntry[] = [];

  for (const { key, text } of objects) {
    const record = parseNonExpiredRecord(text, nowMs);

    if (!record || seenIds.has(record.id)) continue;
    const receivedMs = Date.parse(record.receivedAt);

    const inWindow =
      windowEndMs > windowStartMs && receivedMs >= windowStartMs && receivedMs < windowEndMs;

    if (!inWindow && !pendingKeySet.has(key)) continue;
    seenIds.add(record.id);

    if (record.status !== "received") {
      ready.push(record);
      continue;
    }

    if (nowMs - receivedMs <= DIGEST_PENDING_MAX_AGE_MS) {
      pending.push({ id: record.id, key, receivedAt: record.receivedAt });
    }
  }

  pending.sort(comparePending);

  return { ready, pending: pending.slice(0, DIGEST_PENDING_MAX_ITEMS) };
}

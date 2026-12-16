import { decodeFeedbackRecordJson, type FeedbackRecord } from "@polaris/feedback";
import { feedbackBucket, type FeedbackListBucket } from "../../_lib/store";

const DAY_MS = 24 * 60 * 60 * 1000;

const READ_CONCURRENCY = 16;

const RECORD_KEY_RE = /^feedback\/v1\/\d{4}\/\d{2}\/\d{2}\/[a-zA-Z0-9_-]+\.json$/;

export type DigestBucket = Pick<FeedbackListBucket, "get" | "list">;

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

function parseActiveRecord(
  text: string | null,
  windowStartMs: number,
  windowEndMs: number,
  nowMs: number
): FeedbackRecord | null {
  if (text === null) return null;
  const record = decodeFeedbackRecordJson(text);
  const receivedMs = Date.parse(record.receivedAt);

  if (Date.parse(record.expiresAt) <= nowMs) return null;

  if (receivedMs < windowStartMs || receivedMs >= windowEndMs) return null;

  return record;
}

/** Loads non-expired Feedback records received inside `[windowStartMs, windowEndMs)`. */
export async function loadWeekRecords(
  bucket: DigestBucket,
  windowStartMs: number,
  windowEndMs: number,
  nowMs: number = windowEndMs
): Promise<readonly FeedbackRecord[]> {
  const keys = await listWindowKeys(bucket, windowStartMs, windowEndMs);
  const records: FeedbackRecord[] = [];

  for (let i = 0; i < keys.length; i += READ_CONCURRENCY) {
    const batch = keys.slice(i, i + READ_CONCURRENCY);
    const objects = await Promise.all(batch.map((key) => bucket.get(key)));

    for (const object of objects) {
      const record = parseActiveRecord(object?.text ?? null, windowStartMs, windowEndMs, nowMs);

      if (record) records.push(record);
    }
  }

  return records;
}

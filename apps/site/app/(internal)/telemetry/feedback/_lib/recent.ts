/** The Feedback index's data: the newest records of the last 30 days, read once per request. */
import type { FeedbackRecord } from "@polaris/feedback";
import { feedbackBucket, type FeedbackListBucket } from "../../../../api/feedback/_lib/store";
import { utcDayPrefixes } from "../../../../api/feedback/digest/_lib/r2";
import { parseFeedbackId, readFeedback } from "./record";

export const RECENT_DAYS = 30;

const MAX_RECORDS = 100;

const READ_CONCURRENCY = 16;

export interface RecentFeedback {
  readonly kind: "ready";
  readonly records: ReadonlyArray<FeedbackRecord>;
  /** Every record stored in the window, including those past the newest 100. */
  readonly total: number;
  readonly unreadable: number;
}

export type FeedbackIndex =
  | { readonly kind: "unconfigured" }
  | { readonly kind: "failed" }
  | RecentFeedback;

/** Record keys in the window, newest day first; a month's prefix saves a request per day. */
async function recentKeys(bucket: FeedbackListBucket, now: number) {
  const days = new Set(utcDayPrefixes(now - RECENT_DAYS * 86_400_000, now));
  const months = new Set([...days].map((day) => day.replace(/\d{2}\/$/, "")));
  const listed = await Promise.all([...months].map((month) => bucket.list(month)));

  return listed
    .flat()
    .filter((key) => days.has(key.slice(0, key.lastIndexOf("/") + 1)))
    .toSorted((a, b) => b.localeCompare(a));
}

async function readKey(bucket: FeedbackListBucket, key: string, now: number) {
  const id = parseFeedbackId(key.slice(key.lastIndexOf("/") + 1).replace(/\.json$/, ""));

  if (id === null) return "unreadable";

  return readFeedback(bucket, id, now).catch(() => "unreadable" as const);
}

async function recentFeedback(bucket: FeedbackListBucket, now: number): Promise<RecentFeedback> {
  const keys = await recentKeys(bucket, now);
  const newest = keys.slice(0, MAX_RECORDS);
  const records: FeedbackRecord[] = [];
  let unreadable = 0;

  for (let i = 0; i < newest.length; i += READ_CONCURRENCY) {
    const batch = newest.slice(i, i + READ_CONCURRENCY);

    for (const read of await Promise.all(batch.map((key) => readKey(bucket, key, now)))) {
      if (read === "unreadable") unreadable += 1;
      else if (read !== null) records.push(read);
    }
  }

  records.sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt));

  return { kind: "ready", records, total: keys.length, unreadable };
}

function openBucket(): FeedbackListBucket | null {
  try {
    return feedbackBucket(process.env);
  } catch {
    return null;
  }
}

async function readIndex(now: number): Promise<FeedbackIndex> {
  const bucket = openBucket();

  if (bucket === null) return { kind: "unconfigured" };

  return recentFeedback(bucket, now).catch(() => ({ kind: "failed" }) as const);
}

/** The index and the moment it was read, which the ages count from. */
export async function loadFeedbackIndex(now = Date.now()) {
  return { index: await readIndex(now), now };
}

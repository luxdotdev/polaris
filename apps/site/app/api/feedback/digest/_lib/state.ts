import { FeedbackId, IsoTimestamp } from "@polaris/feedback";
import { Schema } from "effect";
import type { DigestBucket } from "./r2";

export const DIGEST_STATE_KEY = "digest/v1/state.json";

/** Lag behind wall-clock `now` so in-flight ingest writes settle before the watermark crosses them. */
export const DIGEST_CUTOFF_LAG_MS = 5 * 60 * 1000;

/** Maximum age a `received` record stays in the pending carry-forward list before timing out. */
export const DIGEST_PENDING_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export const DIGEST_PENDING_MAX_ITEMS = 500;

export const PendingDigestEntry = Schema.Struct({
  id: FeedbackId,
  key: Schema.String.check(
    Schema.isPattern(/^feedback\/v1\/\d{4}\/\d{2}\/\d{2}\/[a-zA-Z0-9_-]+\.json$/)
  ),
  receivedAt: IsoTimestamp,
});

export type PendingDigestEntry = typeof PendingDigestEntry.Type;

export const DigestState = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  watermarkIso: IsoTimestamp,
  pending: Schema.Array(PendingDigestEntry).check(Schema.isMaxLength(DIGEST_PENDING_MAX_ITEMS)),
  updatedAt: IsoTimestamp,
});

export type DigestState = typeof DigestState.Type;

const decodeDigestState = Schema.decodeUnknownSync(DigestState, { onExcessProperty: "error" });

const decodeDigestStateJson = Schema.decodeUnknownSync(Schema.fromJsonString(DigestState), {
  onExcessProperty: "error",
});

export type LoadedDigestState = {
  readonly state: DigestState;
  readonly etag: string;
};

/** Loads the persisted digest watermark and pending carry-forward list from R2, or null on first run. */
export async function loadDigestState(bucket: DigestBucket): Promise<LoadedDigestState | null> {
  const object = await bucket.get(DIGEST_STATE_KEY);

  if (!object) return null;

  return {
    state: decodeDigestStateJson(object.text),
    etag: object.etag,
  };
}

/** Conditionally persists the next digest watermark and pending carry-forward list to R2. */
export async function saveDigestState(
  bucket: DigestBucket,
  next: DigestState,
  previousEtag: string | null
): Promise<boolean> {
  const validated = decodeDigestState(next);

  return bucket.put(
    DIGEST_STATE_KEY,
    JSON.stringify(validated),
    previousEtag === null ? "create" : { etag: previousEtag }
  );
}

/** Whether persisting `next` changes the watermark or carried-forward pending items. */
export function hasDigestStateChanged(previous: DigestState | null, next: DigestState): boolean {
  if (previous === null) return true;

  if (previous.watermarkIso !== next.watermarkIso) return true;

  if (previous.pending.length !== next.pending.length) return true;

  for (let i = 0; i < next.pending.length; i++) {
    const prev = previous.pending[i];
    const curr = next.pending[i];

    if (!prev || !curr || prev.id !== curr.id || prev.key !== curr.key) return true;
  }

  return false;
}

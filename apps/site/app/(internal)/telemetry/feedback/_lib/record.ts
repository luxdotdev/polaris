/** Reads one Feedback record for the admin page and decides what its diagnostics bundle shows. */
import { createHash } from "node:crypto";
import { Option, Schema } from "effect";
import {
  FeedbackId,
  decodeFeedbackRecordJson,
  type FeedbackRecord,
  type StoredDiagnosticsRef,
} from "@polaris/feedback";
import type { FeedbackBucket } from "../../../../api/feedback/_lib/store";
import { recordKey } from "../../../../api/feedback/_lib/store";

const decodeId = Schema.decodeUnknownOption(FeedbackId);

/** A route segment that could name a stored record, or null. */
export function parseFeedbackId(value: string): FeedbackId | null {
  const id = Option.getOrNull(decodeId(value));

  return id !== null && /^\d{4}-\d{2}-\d{2}_/.test(id) ? id : null;
}

/** The record, or null when it was never stored, is past its 180 days, or doesn't decode. */
export async function readFeedback(
  bucket: FeedbackBucket,
  id: FeedbackId,
  now: number
): Promise<FeedbackRecord | null> {
  const object = await bucket.get(recordKey(id));

  if (object === null) return null;

  const record = decodeFeedbackRecordJson(object.text);

  return record.id === id && Date.parse(record.expiresAt) > now ? record : null;
}

export type BundleState =
  | { readonly kind: "none" }
  | { readonly kind: "expired"; readonly expiredAt: string }
  | { readonly kind: "available"; readonly ref: StoredDiagnosticsRef };

/** A bundle past its 30 days is expired even if R2's lifecycle hasn't deleted it yet. */
export function bundleState(record: FeedbackRecord, now: number): BundleState {
  const ref = record.diagnostics;

  if (ref === null) return { kind: "none" };

  if (Date.parse(ref.expiresAt) <= now) return { kind: "expired", expiredAt: ref.expiresAt };

  return { kind: "available", ref };
}

export type BundleRead =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "gone" }
  | { readonly kind: "missing" };

/** The bundle's bytes, checked against the digest stored with the Feedback. */
export async function readBundle(
  bucket: FeedbackBucket,
  record: FeedbackRecord,
  now: number
): Promise<BundleRead> {
  const state = bundleState(record, now);

  if (state.kind === "none") return { kind: "missing" };

  if (state.kind === "expired") return { kind: "gone" };

  const object = await bucket.get(state.ref.r2Key);

  if (object === null) return { kind: "gone" };

  const digest = createHash("sha256").update(object.text).digest("hex");

  return digest === state.ref.sha256Hex ? { kind: "ok", text: object.text } : { kind: "missing" };
}

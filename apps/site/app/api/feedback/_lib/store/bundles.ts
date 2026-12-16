import { createHash, createHmac } from "node:crypto";
import {
  DiagnosticsBundleId,
  feedbackDiagnosticsExpiresAt,
  feedbackDiagnosticsR2Key,
  type DiagnosticsBundleRef,
  type StoredDiagnosticsRef,
} from "@polaris/feedback";
import type { FeedbackBucket } from "./r2";

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");

// Scope content-addressed keys to the verified sender without persisting an IP or reusable identifier.
function keys(scope: string, ref: DiagnosticsBundleRef, now: string) {
  const keyId = DiagnosticsBundleId.make(
    createHmac("sha256", scope).update(ref.bundleId).digest("hex")
  );

  return [now, new Date(Date.parse(now) - 86_400_000).toISOString()].map((date) =>
    feedbackDiagnosticsR2Key(date, keyId)
  );
}

export async function lookupBundle(
  bucket: FeedbackBucket,
  scope: string,
  ref: DiagnosticsBundleRef,
  now: string
): Promise<StoredDiagnosticsRef | null> {
  for (const r2Key of keys(scope, ref, now)) {
    const object = await bucket.get(r2Key);

    if (!object) continue;

    if (Buffer.byteLength(object.text) !== ref.byteLength || digest(object.text) !== ref.sha256Hex)
      return null;

    const { bundleId, sha256Hex, byteLength } = ref;

    return {
      bundleId,
      sha256Hex,
      byteLength,
      r2Key,
      expiresAt: feedbackDiagnosticsExpiresAt(object.uploadedAt),
    };
  }

  return null;
}

export async function saveBundle(
  bucket: FeedbackBucket,
  scope: string,
  ref: DiagnosticsBundleRef,
  now: string,
  text: string
) {
  if (await lookupBundle(bucket, scope, ref, now)) return true;
  const [key] = keys(scope, ref, now);

  if (!key) throw new Error("Missing diagnostics key");

  if (await bucket.put(key, text, "create")) return true;

  return (await lookupBundle(bucket, scope, ref, now)) !== null;
}

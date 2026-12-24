import { randomUUID } from "node:crypto";
import {
  FeedbackId,
  decodeFeedbackRecord,
  decodeFeedbackRecordJson,
  feedbackAccountIndexR2Key,
  feedbackRecordExpiresAt,
  feedbackRecordR2Key,
  type FeedbackRequest,
  type StoredFeedbackSender,
  type StoredDiagnosticsRef,
} from "@polaris/feedback";
import type { FeedbackBucket } from "./r2";
import { nextTriage, readWithTriage, triageKey, type TriageResult } from "./triage";

export type { TriageResult } from "./triage";

export {
  feedbackBucket,
  parseListObjectsV2Xml,
  type FeedbackBucket,
  type FeedbackListBucket,
  type ListObjectsV2Page,
} from "./r2";

export function newFeedbackId(receivedAt: string) {
  return FeedbackId.make(`${receivedAt.slice(0, 10)}_${randomUUID()}`);
}

export function recordKey(id: FeedbackId) {
  if (!/^\d{4}-\d{2}-\d{2}_/.test(id)) throw new Error("Invalid Feedback date");

  return feedbackRecordR2Key(`${id.slice(0, 10)}T00:00:00Z`, id);
}

export async function saveFeedback(
  bucket: FeedbackBucket,
  request: FeedbackRequest,
  sender: StoredFeedbackSender,
  diagnostics: StoredDiagnosticsRef | null,
  receivedAt: string,
  id: FeedbackId
) {
  const record = decodeFeedbackRecord({
    schemaVersion: 1,
    id,
    receivedAt,
    expiresAt: feedbackRecordExpiresAt(receivedAt),
    status: "received",
    text: request.text,
    sender,
    context: request.context,
    crashSignature: request.crashSignature ?? null,
    ...(request.crashOrigin && { crashOrigin: request.crashOrigin }),
    diagnostics,
    classification: null,
    issueDraft: null,
    linear: null,
  });

  if (sender.kind === "account") {
    const index = feedbackAccountIndexR2Key(sender.personId, id);

    if (
      !(await bucket.put(
        index,
        JSON.stringify({
          id,
          r2Key: recordKey(id),
          triageKey: triageKey(recordKey(id)),
          diagnosticsKey: diagnostics?.r2Key ?? null,
        }),
        "create"
      ))
    )
      throw new Error("Feedback index conflict");
  }

  if (!(await bucket.put(recordKey(id), JSON.stringify(record), "create")))
    throw new Error("Feedback conflict");
}

export async function loadFeedback(bucket: FeedbackBucket, id: FeedbackId) {
  const object = await readWithTriage(bucket.getRaw ?? bucket.get.bind(bucket), recordKey(id));

  if (!object) return null;
  const record = decodeFeedbackRecordJson(object.text);

  if (record.id !== id || Date.parse(record.expiresAt) <= Date.now()) return null;

  return { record, etag: object.etag };
}

export async function recordTriage(bucket: FeedbackBucket, id: FeedbackId, result: TriageResult) {
  const current = await loadFeedback(bucket, id);

  if (!current) return;
  const next = nextTriage(current.record, result);

  if (!next) return;

  // The sidecar ages out in 179 days. Allow 23 hours for retries and leave an hour for clock skew.
  if (Date.now() - Date.parse(current.record.receivedAt) >= 23 * 3600_000)
    throw new Error("Feedback triage window expired");
  const condition = current.record.status === "received" ? "create" : { etag: current.etag };

  if (!(await bucket.put(triageKey(recordKey(id)), JSON.stringify(next), condition)))
    throw new Error("Feedback changed during triage");
}

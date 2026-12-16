import { randomUUID } from "node:crypto";
import {
  FeedbackId,
  decodeFeedbackRecord,
  decodeFeedbackRecordJson,
  feedbackAccountIndexR2Key,
  feedbackRecordExpiresAt,
  feedbackRecordR2Key,
  type FeedbackRecord,
  type FeedbackRequest,
  type StoredFeedbackSender,
  type StoredDiagnosticsRef,
} from "@polaris/feedback";
import type { FeedbackBucket } from "./r2";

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
        JSON.stringify({ id, r2Key: recordKey(id), diagnosticsKey: diagnostics?.r2Key ?? null }),
        "create"
      ))
    )
      throw new Error("Feedback index conflict");
  }

  if (!(await bucket.put(recordKey(id), JSON.stringify(record), "create")))
    throw new Error("Feedback conflict");
}

export async function loadFeedback(bucket: FeedbackBucket, id: FeedbackId) {
  const object = await bucket.get(recordKey(id));

  if (!object) return null;
  const record = decodeFeedbackRecordJson(object.text);

  if (record.id !== id || Date.parse(record.expiresAt) <= Date.now()) return null;

  return { record, etag: object.etag };
}

export type TriageResult = Pick<FeedbackRecord, "issueDraft" | "linear"> & {
  classification: NonNullable<FeedbackRecord["classification"]>;
};

export async function recordTriage(bucket: FeedbackBucket, id: FeedbackId, result: TriageResult) {
  const current = await loadFeedback(bucket, id);

  if (!current || current.record.status !== "received") return;
  let status: FeedbackRecord["status"] = "classified";

  if (result.classification.spam) status = "dropped-spam";
  else if (result.linear) status = "filed";

  const record = decodeFeedbackRecord({
    ...current.record,
    classification: result.classification,
    issueDraft: result.issueDraft,
    linear: result.linear,
    status,
  });

  if (!(await bucket.put(recordKey(id), JSON.stringify(record), { etag: current.etag })))
    throw new Error("Feedback changed during triage");
}

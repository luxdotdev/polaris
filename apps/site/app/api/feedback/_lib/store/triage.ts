import {
  decodeFeedbackRecordJson,
  FeedbackClassification,
  FeedbackIssueDraft,
  FeedbackLinearLink,
  type FeedbackRecord,
} from "@polaris/feedback";
import { Schema } from "effect";
import type { FeedbackBucket } from "./r2";

const Sidecar = Schema.Struct({
  status: Schema.Literals(["classified", "dropped-spam", "filed"]),
  classification: FeedbackClassification,
  issueDraft: Schema.NullOr(FeedbackIssueDraft),
  linear: Schema.NullOr(FeedbackLinearLink),
});

const decodeSidecar = Schema.decodeUnknownSync(Schema.fromJsonString(Sidecar), {
  onExcessProperty: "error",
});

export const triageKey = (key: string) => key.replace(/^feedback\//, "triage/");

// Keep the immutable object's upload time, but use the sidecar ETag for conditional triage updates.
export async function readWithTriage(get: FeedbackBucket["get"], key: string) {
  const base = await get(key);

  if (!base || !key.startsWith("feedback/v1/")) return base;
  const result = await get(triageKey(key));

  if (!result) return base;
  const record = decodeFeedbackRecordJson(base.text);
  const triage = decodeSidecar(result.text);

  return { ...base, text: JSON.stringify({ ...record, ...triage }), etag: result.etag };
}

export type TriageResult = Omit<typeof Sidecar.Type, "status">;

export function nextTriage(record: FeedbackRecord, result: TriageResult) {
  if (record.status === "classified" && result.linear && record.classification)
    return Sidecar.make({
      status: "filed",
      classification: record.classification,
      issueDraft: record.issueDraft,
      linear: result.linear,
    });

  if (record.status !== "received") return null;
  let status: (typeof Sidecar.Type)["status"] = "classified";

  if (result.classification.spam) status = "dropped-spam";
  else if (result.linear) status = "filed";

  return Sidecar.make({ ...result, status });
}

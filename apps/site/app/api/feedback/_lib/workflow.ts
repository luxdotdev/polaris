import type {
  FeedbackClassification,
  FeedbackId,
  FeedbackIssueDraft,
  FeedbackLinearLink,
} from "@polaris/feedback";
import { feedbackBucket, loadFeedback, recordTriage, type TriageResult } from "./store";
import * as triage from "./triage";

export interface Classified {
  classification: FeedbackClassification;
  issueDraft: FeedbackIssueDraft | null;
}

export type Duplicate = Pick<FeedbackLinearLink, "duplicateOf" | "duplicateMatch">;

async function read(id: FeedbackId) {
  const current = await loadFeedback(feedbackBucket(), id);

  if (!current) throw new Error("Feedback no longer available");

  return current.record;
}

async function classify(id: FeedbackId) {
  "use step";

  return triage.classify(await read(id));
}

async function dedupe(id: FeedbackId, classified: Classified) {
  "use step";

  return triage.dedupe(await read(id), classified);
}

async function file(id: FeedbackId, classified: Classified, duplicate: Duplicate) {
  "use step";

  return triage.file(await read(id), classified, duplicate);
}

async function record(id: FeedbackId, result: TriageResult) {
  "use step";
  await recordTriage(feedbackBucket(), id, result);
}

export async function feedbackIntake(id: FeedbackId) {
  "use workflow";
  const classified = await classify(id);
  const duplicate = await dedupe(id, classified);
  const linear = await file(id, classified, duplicate);
  await record(id, { ...classified, linear });
}

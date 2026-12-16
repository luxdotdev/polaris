import type {
  FeedbackClassification,
  FeedbackId,
  FeedbackIssueDraft,
  FeedbackLinearLink,
} from "@polaris/feedback";
import { feedbackBucket, loadFeedback, recordTriage } from "./store";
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

async function readClassified(id: FeedbackId) {
  const record = await read(id);
  const { classification, issueDraft } = record;

  if (!classification) throw new Error("Missing Feedback classification");

  return { record, classified: { classification, issueDraft } };
}

// Step arguments and results persist in Workflow history. Keep the draft in R2, including on replay.
export async function classify(id: FeedbackId): Promise<boolean> {
  "use step";
  const record = await read(id);

  if (record.status !== "received") return record.status === "classified" && !!record.issueDraft;

  const classified = await triage.classify(record);
  await recordTriage(feedbackBucket(), id, { ...classified, linear: null });

  return classified.issueDraft !== null;
}

async function dedupe(id: FeedbackId): Promise<Duplicate> {
  "use step";
  const { record, classified } = await readClassified(id);

  return triage.dedupe(record, classified);
}

async function file(id: FeedbackId, duplicate: Duplicate): Promise<FeedbackLinearLink | null> {
  "use step";
  const { record, classified } = await readClassified(id);

  if (record.linear) return null;

  return triage.file(record, classified, duplicate);
}

async function record(id: FeedbackId, linear: FeedbackLinearLink) {
  "use step";
  const { classified } = await readClassified(id);
  await recordTriage(feedbackBucket(), id, { ...classified, linear });
}

export async function feedbackIntake(id: FeedbackId) {
  "use workflow";

  if (!(await classify(id))) return;
  const duplicate = await dedupe(id);
  const linear = await file(id, duplicate);

  if (linear) await record(id, linear);
}

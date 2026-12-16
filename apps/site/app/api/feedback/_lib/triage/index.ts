import type { FeedbackRecord, FeedbackLinearLink } from "@polaris/feedback";
import type { Classified, Duplicate } from "../workflow";

export async function classify(_record: FeedbackRecord): Promise<Classified> {
  throw new Error("NotImplemented: classify");
}

export async function dedupe(_record: FeedbackRecord, _classified: Classified): Promise<Duplicate> {
  throw new Error("NotImplemented: dedupe");
}

export async function file(
  _record: FeedbackRecord,
  _classified: Classified,
  _duplicate: Duplicate
): Promise<FeedbackLinearLink | null> {
  throw new Error("NotImplemented: file");
}

/** What the Feedback page shows an admin, read once per request outside the render. */
import type { FeedbackRecord } from "@polaris/feedback";
import { feedbackBucket } from "../../../../api/feedback/_lib/store";
import { sessionSecret, type Admin } from "../../../../../lib/telemetry/adminSession";
import { bundleHref, bundleToken } from "./link";
import { bundleState, parseFeedbackId, readFeedback, type BundleState } from "./record";

export interface FeedbackPageData {
  readonly record: FeedbackRecord;
  readonly bundle: BundleState;
  readonly bundleHref: string | null;
}

/** Null when the id names no record this admin may still see. */
export async function loadFeedbackPage(
  rawId: string,
  admin: Admin,
  now = Date.now()
): Promise<FeedbackPageData | null> {
  const id = parseFeedbackId(rawId);

  if (id === null) return null;

  const record = await readFeedback(feedbackBucket(process.env), id, now);

  if (record === null) return null;

  const bundle = bundleState(record, now);
  const secret = sessionSecret(process.env);

  const href =
    bundle.kind === "available" && secret !== null
      ? bundleHref(id, bundleToken(secret, id, admin.personId, now))
      : null;

  return { record, bundle, bundleHref: href };
}

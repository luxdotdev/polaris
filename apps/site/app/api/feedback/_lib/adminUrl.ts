/** Where a Feedback record's admin page lives; Linear issues and the digest link here. */
import type { FeedbackId } from "@polaris/feedback";

export const FEEDBACK_ADMIN_ORIGIN = "https://polaris.lux.dev";

/** Under /telemetry, the only path the admin session cookie and its sign-in gate cover. */
export const feedbackAdminPath = (id: FeedbackId): string =>
  `/telemetry/feedback/${encodeURIComponent(id)}`;

export const feedbackAdminUrl = (id: FeedbackId): string =>
  `${FEEDBACK_ADMIN_ORIGIN}${feedbackAdminPath(id)}`;

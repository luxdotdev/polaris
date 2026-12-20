/** The sent toast (DESIGN.md, Feedback, F4): shown when a send answers, open dialog or not. */
import { PixelCheckIcon, showToast } from "@polaris/ui";
import { Predicate } from "effect";
import type { FeedbackSent } from "../../shared/feedbackContract.ts";

export const sentMessage = (sent: FeedbackSent): string | undefined => {
  const lines = [
    sent.replyTo === null ? null : `If we need more, we'll write to ${sent.replyTo}.`,
    sent.diagnosticsMissing === null
      ? null
      : `Diagnostics weren't attached: ${sent.diagnosticsMissing}.`,
  ].filter(Predicate.isNotNull);

  return lines.length === 0 ? undefined : lines.join(" ");
};

export const sentToast = (sent: FeedbackSent) =>
  showToast({
    source: "starlight",
    icon: <PixelCheckIcon />,
    title: "Feedback sent. Thank you.",
    message: sentMessage(sent),
  });

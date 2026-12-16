import { CrashPromptRequestInputs } from "./crashPrompt.ts";
import { DiagnosticsRequestInputs } from "./diagnosticsContract.ts";
import { FeedbackRequestInputs } from "./feedbackContract.ts";

/** Requests to report a problem: Export diagnostics, Feedback and the crash prompt. */
export const SupportRequestInputs = {
  ...DiagnosticsRequestInputs,
  ...FeedbackRequestInputs,
  ...CrashPromptRequestInputs,
};

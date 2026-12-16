import { crashPromptHandlers } from "../crashes/ipc.ts";
import { diagnosticsHandlers } from "./diagnostics.ts";
import { feedbackHandlers, type FeedbackIpcContext } from "./feedback.ts";

/** The ways to report a problem: Export diagnostics, Feedback and the crash prompt. */
export const supportHandlers = (ctx: FeedbackIpcContext) => ({
  ...diagnosticsHandlers(ctx.diagnostics),
  ...feedbackHandlers(ctx),
  ...crashPromptHandlers(ctx),
});

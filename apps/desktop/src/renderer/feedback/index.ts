/** Feedback (ADR 0150, ENG-1674): the title bar's button and dialog, and `openFeedback`. */
export { FeedbackButton, feedbackShortcut } from "./FeedbackButton.tsx";

export { FeedbackDialog } from "./FeedbackDialog.tsx";

export { closeFeedback, type FeedbackOpening, openFeedback } from "./store.ts";

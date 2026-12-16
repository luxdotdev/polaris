/**
 * Sender boundary for submitting Feedback to `POST /api/feedback/v1` (ADR 0150, ENG-1674).
 * Declares only the interface and Effect service tag so Clients and routes build against it
 * without coupling to an HTTP or test implementation.
 */
import { Context, type Effect } from "effect";
import type { FeedbackAccepted, FeedbackError, FeedbackRequest } from "./schema.ts";

/** Effect-returning boundary for sending one validated `FeedbackRequest`. */
export interface FeedbackSender {
  readonly send: (request: FeedbackRequest) => Effect.Effect<FeedbackAccepted, FeedbackError>;
}

/** Effect `Context.Service` tag for providing a `FeedbackSender` through a Layer. */
export class FeedbackSenderService extends Context.Service<FeedbackSenderService, FeedbackSender>()(
  "@polaris/feedback/FeedbackSender"
) {}

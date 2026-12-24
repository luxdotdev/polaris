/**
 * Queued Turns (ENG-941): in a shared Agent Session, a Turn sent while another is in flight
 * waits in the session's queue, first in first out, and starts when the Turn before it ends.
 * So does one sent with `queue: true`, or as `SendFeedback`, in any session.
 * Capability `session.queued-turns`; Clients that announced it get the queue in the session
 * snapshot and its events.
 */
import { Predicate, Schema } from "effect";
import { sameActor } from "./comments.ts";
import { Attachment } from "./domain.ts";
import { Actor } from "./extensions.ts";
import { CommentId, SessionId, Timestamp, TurnId } from "./ids.ts";
import { optionalNullable } from "./models.ts";
import { FeedbackBatch } from "./review.ts";

/** A Turn waiting its turn. `id` becomes the Turn's id when it starts. */
export class QueuedTurn extends Schema.Class<QueuedTurn>("QueuedTurn")({
  id: TurnId,
  sessionId: SessionId,
  prompt: Schema.String,
  attachments: Schema.Array(Attachment),
  /** Who sent it; the Turn it becomes keeps this Actor. */
  actor: Actor,
  queuedAt: Timestamp,
  editedAt: optionalNullable(Timestamp),
  /** False when its sender did not hold `approve` as it queued (`queuedTurnMayStart`). */
  approves: optionalNullable(Schema.Boolean),
  /** A queued `SendFeedback`'s batch and Comments, for the Turn it starts as (`Turn.feedback`). */
  feedback: optionalNullable(FeedbackBatch),
  commentIds: Schema.optionalKey(Schema.Array(CommentId)),
}) {}

/** The queue's events on the session's log (`events.ts`). A queued Turn starting is its `TurnStarted`. */
export const queuedTurnEventFields = {
  /** A Turn sent while one is in flight, or behind a paused queue: `turn` joins the end. */
  TurnQueued: { turn: QueuedTurn },
  /** `EditQueuedTurn`: its author or the owner changed the prompt; its place is kept. */
  QueuedTurnEdited: {
    sessionId: SessionId,
    turnId: TurnId,
    prompt: Schema.String,
    actor: Actor,
    /** Replaces Review metadata; absent on legacy edits and edits to ordinary messages. */
    review: Schema.optionalKey(
      Schema.Struct({
        feedback: Schema.NullOr(FeedbackBatch),
        commentIds: Schema.Array(CommentId),
      })
    ),
  },
  /**
   * The queued Turn will not start. `actor` is who cancelled it (`CancelQueuedTurn`); null
   * when the Host dropped it with `reason`, because the Turn in flight did not end cleanly.
   */
  QueuedTurnCancelled: {
    sessionId: SessionId,
    turnId: TurnId,
    actor: Schema.NullOr(Actor),
    reason: Schema.NullOr(Schema.String),
  },
};

/**
 * Whether `actor` may cancel or edit `queued`: its author, or the owner (any Actor that is
 * not a Teammate).
 */
export const mayChangeQueuedTurn = (queued: QueuedTurn, actor: Actor): boolean =>
  !Predicate.isTagged(actor, "Teammate") || sameActor(queued.actor, actor);

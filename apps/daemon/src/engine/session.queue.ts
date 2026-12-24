/**
 * Queued Turns in the Session machine (ENG-941, README.md here): in a shared session a Turn
 * sent while one is in flight waits its turn, and starts when the Turn before it ends. In any
 * session an explicit Queue and a Review's feedback (ENG-957) wait too.
 */
import {
  Actor,
  commentsPrompt,
  feedbackPrompt,
  FeedbackBatch,
  DomainEvent,
  harnessTriggered,
  mayChangeQueuedTurn,
  QueuedTurn,
  queuedTurnMayStart,
  type Turn,
} from "@polaris/protocol";
import { Result } from "effect";
import { ASIDE_NOT_A_TURN, isAsideCommand } from "../aside/reserved.ts";
import { commentsOf } from "../store/comments.ts";
import { patchQueuedTurn, patchTurn, type SessionRecord, workingTurn } from "../store/model.ts";
import { queueOf } from "../store/queuedTurns.ts";
import type { BarredTurn, SessionInput } from "./session.inputs.ts";
import { type Context, type Enqueue, need, reject, settle } from "./session.settle.ts";
import { childStopPending } from "./session.childStop.ts";
import { takesTurn, turnRefusal, userTurn } from "./session.turns.ts";

/** The most Turns a session keeps waiting; one more is refused. */
export const QUEUE_LIMIT = 20;

const QUEUES = new Set(["starting", "working", "needs-you"]);

type SendInput = Extract<SessionInput, { type: "turn.send" }>;

/** A paused queue: Turns wait behind no Turn, since the one before them was interrupted. */
export const isPaused = (record: SessionRecord): boolean =>
  queueOf(record).length > 0 && workingTurn(record) === undefined;

/**
 * Whether a sent Turn waits: the Client asked or the session allows it, and a Turn is in flight;
 * or the queue is paused, where it joins the back whoever sent it.
 */
export const queuesTurn = (record: SessionRecord, input: SendInput): boolean =>
  (isPaused(record) && takesTurn(record)) ||
  ((input.queueRequested === true || input.queue === true) &&
    workingTurn(record) !== undefined &&
    QUEUES.has(record.session.state));

/** `turn` as it waits: a `SendFeedback`'s batch and Comments go with it. */
const waiting = (record: SessionRecord, turn: Turn, approves: boolean): QueuedTurn => {
  const queued = new QueuedTurn({
    id: turn.id,
    sessionId: record.session.id,
    prompt: turn.prompt,
    attachments: turn.attachments,
    actor: turn.actor ?? Actor.cases.Client.make({}),
    queuedAt: turn.startedAt,
    editedAt: null,
    approves,
    feedback: turn.feedback ?? null,
  });

  return turn.commentIds === undefined
    ? queued
    : patchQueuedTurn(queued, { commentIds: turn.commentIds });
};

/** The sent Turn joining the queue, or why it can't. The decider stamps who sent it. */
export const queueTurn = (
  record: SessionRecord,
  turn: Turn,
  approves: boolean
): Result.Result<ReadonlyArray<DomainEvent>, string> =>
  queueOf(record).length >= QUEUE_LIMIT
    ? Result.fail(`the queue is full (${QUEUE_LIMIT} Turns); wait for one to start`)
    : Result.succeed([
        DomainEvent.cases.TurnQueued.make({ turn: waiting(record, turn, approves) }),
      ]);

const cancelledByHost = (queued: QueuedTurn, reason: string) =>
  DomainEvent.cases.QueuedTurnCancelled.make({
    sessionId: queued.sessionId,
    turnId: queued.id,
    actor: null,
    reason,
  });

/** Why a queued Turn may not start any more: it is `/btw`, or its sender lost its access. */
const barredReason = (
  record: SessionRecord,
  queued: QueuedTurn,
  barred: ReadonlyArray<BarredTurn>
): string | null => {
  // A `/btw` queued before the decider refused them, or by any path around it (ADR 0125).
  if (isAsideCommand(queued.prompt)) return ASIDE_NOT_A_TURN;
  const listed = barred.find((b) => b.turnId === queued.id);

  if (listed !== undefined) return listed.reason;

  return queuedTurnMayStart(queued, record.session.permissionMode)
    ? null
    : "The session approves for itself now, and its sender can't approve";
};

/**
 * What a clean Turn end does to the queue: `/btw` and Turns whose sender lost access are cancelled, and
 * the first of the rest starts at `at`, keeping its Actor (`started` is null with none left).
 */
export const nextQueued = (
  record: SessionRecord,
  at: string,
  barred: ReadonlyArray<BarredTurn>
) => {
  const cancelled: Array<DomainEvent> = [];
  const waiting: Array<QueuedTurn> = [];

  for (const queued of queueOf(record)) {
    const reason = barredReason(record, queued, barred);

    if (reason === null) waiting.push(queued);
    else cancelled.push(cancelledByHost(queued, reason));
  }

  const [head] = waiting;

  if (head === undefined) return { cancelled, started: null };

  // A legacy edit may have left Review metadata that no longer matches its prompt.
  const review = head.editedAt === null ? undefined : editedReview(record, head, head.prompt);
  const feedback = review === undefined ? (head.feedback ?? null) : review.feedback;
  const commentIds = review?.commentIds ?? head.commentIds;

  const sent = patchTurn(
    userTurn(record.session, {
      id: head.id,
      prompt: head.prompt,
      attachments: head.attachments,
      at,
    }),
    { actor: head.actor, feedback }
  );

  const turn =
    commentIds === undefined || commentIds.length === 0 ? sent : patchTurn(sent, { commentIds });

  return { cancelled, started: DomainEvent.cases.TurnStarted.make({ turn, actor: head.actor }) };
};

/** Every queued Turn cancelled by the Host, whatever the session is doing. */
export const clearQueue = (record: SessionRecord, reason: string): Array<DomainEvent> =>
  queueOf(record).map((queued) => cancelledByHost(queued, reason));

/** The queue dropped with the Turn in flight, which did not end cleanly. A paused queue stays. */
export const dropQueue = (record: SessionRecord, reason: string): Array<DomainEvent> =>
  workingTurn(record) === undefined ? [] : clearQueue(record, reason);

type EndedInput = Extract<SessionInput, { type: "harness.turnEnded" }>;

/**
 * What a Turn's end does to the queue behind it: completed, the head starts; interrupted, the
 * queue pauses untouched; failed (or ended by a terminal UI), it is dropped.
 */
export const afterTurn = (record: SessionRecord, event: EndedInput, withState: boolean) => {
  if (!withState || event.status === "failed")
    return {
      cancelled: dropQueue(record, event.error ?? "The turn before it did not finish"),
      started: null,
    };

  return childStopPending(record) || event.status === "interrupted"
    ? { cancelled: [], started: null }
    : nextQueued(record, event.at, event.barred ?? []);
};

interface ReviewText {
  readonly block: string;
  readonly body: string;
}

/** Match complete quoted blocks before standalone bodies whose Comment can be identified. */
const retainedReviewText = (prompt: string, sections: ReadonlyArray<ReviewText>) => {
  const spans = [`\n\n${prompt.trim()}\n\n`];

  const take = (text: string) => {
    if (text === "") return false;

    const block = `\n\n${text}\n\n`;
    const index = spans.findIndex((span) => span.includes(block));

    if (index < 0) return false;

    const span = spans[index]!;
    const start = span.indexOf(block) + 2;

    spans.splice(index, 1, span.slice(0, start), span.slice(start + text.length));

    return true;
  };

  const quoted = sections.map(({ block }) => take(block));

  const unquoted = Map.groupBy(
    sections.filter((_, i) => quoted[i] !== true),
    ({ body }) => body
  );

  const retained = sections.map(
    ({ body }, i) => quoted[i] === true || (unquoted.get(body)?.length === 1 && take(body))
  );

  const message = spans
    .flatMap((span) => {
      const text = span.trim();

      return text === "" ? [] : [text];
    })
    .join("\n\n");

  return { retained, message: message || null };
};

const editedReview = (record: SessionRecord, queued: QueuedTurn, prompt: string) => {
  if (queued.feedback == null) return undefined;
  const comments = commentsOf(record);

  const drafts = queued.feedback.comments.map((draft) => ({
    draft,
    block: feedbackPrompt(new FeedbackBatch({ message: null, comments: [draft] })),
    body: draft.note.trim(),
  }));

  const carried = (queued.commentIds ?? []).flatMap((id) => {
    const comment = comments.get(id);

    return comment === undefined
      ? []
      : [{ id, block: commentsPrompt(null, [comment]), body: comment.body.trim() }];
  });

  const { retained, message } = retainedReviewText(prompt, [...drafts, ...carried]);
  const keptDrafts = drafts.filter((_, i) => retained[i]).map(({ draft }) => draft);
  const commentIds = carried.filter((_, i) => retained[drafts.length + i]).map(({ id }) => id);

  return {
    feedback:
      keptDrafts.length === 0 && commentIds.length === 0
        ? null
        : new FeedbackBatch({ message, comments: keptDrafts }),
    commentIds,
  };
};

type ChangeInput = Extract<SessionInput, { type: "queue.cancel" | "queue.edit" }>;

/** A cancel or an edit of a queued Turn by its author or the owner, or why it is refused. */
export const changeQueued = (
  record: SessionRecord,
  input: ChangeInput
): Result.Result<ReadonlyArray<DomainEvent>, string> => {
  const queued = queueOf(record).find((q) => q.id === input.turnId);
  const cancel = input.type === "queue.cancel";

  if (queued === undefined) return Result.fail("that Turn is no longer queued");

  if (!mayChangeQueuedTurn(queued, input.actor))
    return Result.fail(
      `only its author or the session's owner can ${cancel ? "cancel" : "edit"} a queued Turn`
    );

  const target = { sessionId: record.session.id, turnId: queued.id, actor: input.actor };

  if (cancel)
    return Result.succeed([
      DomainEvent.cases.QueuedTurnCancelled.make({ ...target, reason: null }),
    ]);

  if (input.prompt.trim() === "") return Result.fail("the prompt is empty");

  if (input.prompt === queued.prompt) return Result.succeed([]);
  const review = editedReview(record, queued, input.prompt);
  const edit = { ...target, prompt: input.prompt };

  return Result.succeed([
    DomainEvent.cases.QueuedTurnEdited.make(review === undefined ? edit : { ...edit, review }),
  ]);
};

const admitSend =
  (steerNative: boolean) =>
  ({ context, event }: { context: Context; event: SendInput }, enq: Enqueue) => {
    const record = need(context);

    if (childStopPending(record)) return reject(enq, turnRefusal(record, "send"));

    if (
      steerNative &&
      event.queueRequested !== true &&
      harnessTriggered(workingTurn(record)?.trigger)
    )
      return settle(enq, record, []);

    if (!queuesTurn(record, event)) return reject(enq, turnRefusal(record, "send"));
    const queued = queueTurn(record, event.turn, event.approves !== false);

    return Result.isSuccess(queued)
      ? settle(enq, record, queued.success)
      : reject(enq, queued.failure);
  };

/** A Turn sent with one in flight: it joins a shared session's queue, else it is refused. */
export const queueOrRefuse = admitSend(false);

/** A native Turn accepts an ordinary send as a steer; an explicit Queue still queues. */
export const sendWhileWorking = admitSend(true);

/** A queued Turn cancelled or edited, or the refusal. */
export const changeQueue = (
  { context, event }: { context: Context; event: ChangeInput },
  enq: Enqueue
) => {
  const record = need(context);
  const changed = changeQueued(record, event);

  return Result.isSuccess(changed)
    ? settle(enq, record, changed.success)
    : reject(enq, changed.failure);
};

type ResumeInput = Extract<SessionInput, { type: "queue.resume" }>;

/** `ResumeQueue`: a paused queue's head starts, as a Turn sent now would, with its own Actor. */
export const resumeQueue = (
  { context, event }: { context: Context; event: ResumeInput },
  enq: Enqueue
) => {
  const record = need(context);

  if (workingTurn(record) !== undefined)
    return reject(enq, "a Turn is working; the queue is not paused");

  if (queueOf(record).length === 0) return reject(enq, "no Turns are queued");

  if (!takesTurn(record)) return reject(enq, turnRefusal(record, "send"));
  const next = nextQueued(record, event.at, event.barred);

  return next.started === null
    ? settle(enq, record, next.cancelled)
    : settle(enq, record, [...next.cancelled, next.started], {
        state: record.session.state === "idle" ? "working" : "starting",
      });
};

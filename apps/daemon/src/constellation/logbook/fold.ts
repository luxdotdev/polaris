/**
 * A Task's Logbook as a pure fold over its Constellation's events (ADR 0119). Nothing here is
 * stored: every read folds the log again, and the feed folds each new event onto the last.
 */
import {
  type Actor,
  type AttemptId,
  type AttemptNumber,
  ConstellationEvent,
  type LogbookAuthor,
  LogbookEntry,
  MessageHold,
  MessageTarget,
  type Sequence,
  type SessionId,
  type Task,
  type TaskId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { frameLine } from "../delivery/framing.ts";
import {
  type ConstellationRecord,
  foldConstellation,
  inputDeliveryKey,
  questionKey,
} from "../../store/constellation.ts";
import { workerMessageAttempts } from "../heldMessages.ts";
import { activeAttempt, latestAttempt } from "../projections.ts";

/** One committed Constellation event, as the store's envelope carries it. */
export interface LogbookEvent {
  readonly sequence: Sequence;
  readonly occurredAt: string;
  readonly event: ConstellationEvent;
}

/** Where an Attempt sits in its Task: its ordinal, and the event that started it. */
export interface AttemptOrdinal {
  readonly taskId: TaskId;
  readonly number: AttemptNumber;
  readonly sequence: Sequence;
}

/** What the fold carries between events: the graph, each Attempt's ordinal, each verdict's session. */
export interface LogbookFold {
  readonly record: ConstellationRecord | undefined;
  readonly ordinals: ReadonlyMap<AttemptId, AttemptOrdinal>;
  /** The Inspector's session behind each Inspection entry, by entry id. */
  readonly inspectors: ReadonlyMap<string, SessionId>;
}

export const emptyLogbook: LogbookFold = {
  record: undefined,
  ordinals: new Map(),
  inspectors: new Map(),
};

type Event<Tag extends ConstellationEvent["_tag"]> = Extract<ConstellationEvent, { _tag: Tag }>;

/** One event with the graph on both sides of it. */
interface Step {
  readonly before: ConstellationRecord;
  readonly after: ConstellationRecord;
  readonly ordinals: LogbookFold["ordinals"];
  readonly envelope: LogbookEvent;
}

const E = LogbookEntry.cases;

const none: ReadonlyArray<LogbookEntry> = [];

/** The fields every entry has. A null `attemptId` files it under the Task's latest Attempt. */
const base = (
  step: Step,
  taskId: TaskId,
  attemptId: AttemptId | null,
  author: LogbookAuthor,
  text: string,
  actor: Actor | null = null
) => {
  const filed = attemptId ?? latestAttempt(step.after.graph, taskId)?.id ?? null;

  return {
    id: `${step.envelope.sequence}:${taskId}`,
    sequence: step.envelope.sequence,
    taskId,
    attemptId: filed,
    attempt: filed === null ? null : (step.ordinals.get(filed)?.number ?? null),
    at: step.envelope.occurredAt,
    author,
    actor,
    text,
  };
};

const taskOf = (step: Step, attemptId: AttemptId) =>
  step.after.graph.attempts.find((a) => a.id === attemptId)?.taskId;

/** An entry on the Task of `attemptId`; nothing when the graph doesn't know the Attempt. */
const onAttempt = (
  step: Step,
  attemptId: AttemptId,
  make: (taskId: TaskId) => LogbookEntry
): ReadonlyArray<LogbookEntry> => {
  const taskId = taskOf(step, attemptId);

  return taskId === undefined ? none : [make(taskId)];
};

const brief = (step: Step, task: Task) =>
  E.Brief.make({
    ...base(step, task.id, null, "lead", task.brief),
    title: task.title,
    criteria: task.criteria,
  });

/** An edit is a Logbook entry only when it changes what the worker was told to do. */
const edited = (step: Step, task: Task): ReadonlyArray<LogbookEntry> => {
  const old = step.before.graph.tasks.find((t) => t.id === task.id);

  return old !== undefined &&
    old.brief === task.brief &&
    old.title === task.title &&
    old.criteria.length === task.criteria.length &&
    old.criteria.every((criterion, index) => criterion === task.criteria[index])
    ? none
    : [brief(step, task)];
};

/** Who sent an operator message. Events from before `by` was recorded are read from what they hold. */
const operatorAuthor = (step: Step, e: Event<"OperatorMessageSent">): LogbookAuthor => {
  if (e.by === "user" || e.actor !== null) return "you";

  if (e.by === "navigator") return "navigator";

  if (e.by === "lead" || e.questionId === null || !Predicate.isTagged(e.target, "Worker"))
    return "lead";

  const question = step.before.questions.get(questionKey(e.target.attemptId, e.questionId));

  return question?.question.to === "user" ? "you" : "lead";
};

const operatorMessage = (
  step: Step,
  e: Event<"OperatorMessageSent">
): ReadonlyArray<LogbookEntry> => {
  const author = operatorAuthor(step, e);

  const message = (taskId: TaskId, attemptId: AttemptId) => {
    const data = {
      ...base(step, taskId, attemptId, author, e.text, e.actor),
      channel: "operator" as const,
      peer: null,
      outgoing: false,
    };

    return E.Message.make(e.amend === true ? { ...data, amend: true } : data);
  };

  return MessageTarget.match(e.target, {
    Lead: () => none,
    Navigator: () => none,
    Worker: ({ attemptId }) =>
      onAttempt(step, attemptId, (taskId) =>
        e.questionId === null
          ? message(taskId, attemptId)
          : E.Answer.make({
              ...base(step, taskId, attemptId, author, e.text, e.actor),
              questionId: e.questionId,
            })
      ),
    // Every worker active when it was sent heard it.
    All: () => step.before.graph.attempts.filter(activeAttempt).map((a) => message(a.taskId, a.id)),
  });
};

/** A peer message is on both Logbooks: the sender's as outgoing, the recipient's as received. */
const peerMessage = (step: Step, e: Event<"PeerMessage">): ReadonlyArray<LogbookEntry> => {
  const from = taskOf(step, e.from);
  const to = taskOf(step, e.to);

  if (from === undefined || to === undefined) return none;

  const side = (taskId: TaskId, attemptId: AttemptId, peer: TaskId, outgoing: boolean) =>
    E.Message.make({
      ...base(step, taskId, attemptId, "worker", e.text),
      channel: "peer",
      peer,
      outgoing,
    });

  return from === to
    ? [side(from, e.from, to, true)]
    : [side(from, e.from, to, true), side(to, e.to, from, false)];
};

const question = (step: Step, e: Event<"NotificationQueued">): ReadonlyArray<LogbookEntry> => {
  const { item } = e.notification;

  if (!Predicate.isTagged(item, "Question")) return none;

  return onAttempt(step, item.attemptId, (taskId) =>
    E.Question.make({
      ...base(step, taskId, item.attemptId, "worker", item.question.text),
      question: item.question,
    })
  );
};

const claim = (step: Step, e: Event<"AttemptClaimed">) =>
  onAttempt(step, e.attemptId, (taskId) => {
    const old = step.before.graph.attempts.find((a) => a.id === e.attemptId);

    return E.Claim.make({
      ...base(step, taskId, e.attemptId, "worker", e.claim.summary),
      claim: e.claim,
      amends: old?.state === "review" ? (old.claim?.head ?? null) : null,
    });
  });

const review = (
  step: Step,
  attemptId: AttemptId,
  outcome: (typeof E.Review.Type)["outcome"],
  by: { readonly author: LogbookAuthor; readonly actor?: Actor | null },
  text: string,
  mergedHead: string | null = null
) =>
  onAttempt(step, attemptId, (taskId) =>
    E.Review.make({
      ...base(step, taskId, attemptId, by.author, text, by.actor ?? null),
      outcome,
      mergedHead,
    })
  );

/** The Inspection an Attempt was under when the event landed. */
const inspectionOf = (record: ConstellationRecord, attemptId: AttemptId) =>
  record.graph.attempts.find((a) => a.id === attemptId)?.inspection ?? null;

/** The verdict and where it went; a send-back names the Attempt its SendBack starts next. */
const inspection = (step: Step, e: Event<"InspectionRecorded">) =>
  onAttempt(step, e.attemptId, (taskId) =>
    E.Inspection.make({
      ...base(step, taskId, e.attemptId, "inspector", e.reason),
      verdict: e.verdict,
      route: e.route,
      nextAttempt:
        e.route === "sent_back" ? (step.ordinals.get(e.attemptId)?.number ?? 0) + 1 : null,
      head: inspectionOf(step.before, e.attemptId)?.head ?? null,
    })
  );

/** An Accept under the Inspector's grant is the Inspector's; any other is the Lead's. */
const acceptedBy = (step: Step, attemptId: AttemptId): LogbookAuthor =>
  inspectionOf(step.before, attemptId)?.state === "accepted" ? "inspector" : "lead";

const entriesOf = (step: Step): ReadonlyArray<LogbookEntry> =>
  ConstellationEvent.match(step.envelope.event, {
    ConstellationStarted: (e) => e.constellation.tasks.map((task) => brief(step, task)),
    TaskDeclared: (e) => [brief(step, e.task)],
    ProposalAccepted: (e) => [brief(step, e.task)],
    TaskEdited: (e) => edited(step, e.task),
    AttemptProgressed: (e) =>
      onAttempt(step, e.attemptId, (taskId) =>
        E.Progress.make({
          ...base(step, taskId, e.attemptId, "worker", e.note),
          completed: e.completed,
          total: e.total,
        })
      ),
    NotificationQueued: (e) => (e.replayedQuestion === true ? none : question(step, e)),
    OperatorMessageSent: (e) => operatorMessage(step, e),
    PeerMessage: (e) => peerMessage(step, e),
    AttemptClaimed: (e) => claim(step, e),
    ClaimApproved: (e) =>
      review(step, e.attemptId, "approved", { author: "you", actor: e.actor }, ""),
    ClaimHandedUp: (e) =>
      review(step, e.attemptId, "handed_up", { author: "lead" }, e.reason ?? ""),
    AttemptAccepted: (e) =>
      review(
        step,
        e.attemptId,
        "accepted",
        { author: acceptedBy(step, e.attemptId) },
        (e.findings ?? []).map((f) => `${frameLine(f.message)}: ${frameLine(f.fix)}`).join("\n"),
        e.mergedHead
      ),
    // An Inspector's send-back is its Inspection entry; it adds no review of its own.
    AttemptRejected: (e) =>
      e.by === "inspector"
        ? none
        : review(
            step,
            e.attemptId,
            "sent_back",
            { author: e.by === "user" || e.actor !== null ? "you" : "lead", actor: e.actor },
            e.reason
          ),
    InspectionRecorded: (e) => inspection(step, e),
    // An Inspection is one entry, its verdict; starting or ending without one adds none.
    InspectionStarted: () => none,
    InspectionEnded: () => none,
    AttemptSettled: (e) =>
      onAttempt(step, e.attemptId, (taskId) =>
        E.Lost.make({
          ...base(step, taskId, e.attemptId, "polaris", e.reason),
          outcome: e.outcome,
          failureKind: e.failureKind,
          resetsAt: e.resetsAt,
        })
      ),
    OperatorMessageResolved: (e) => {
      if (e.reason === null) return none;
      const held = step.before.holds.get(e.id);
      const message = step.before.messages.get(e.id);
      const reason = e.reason;

      const note = (taskId: TaskId, attemptId: AttemptId | null) =>
        E.Note.make({ ...base(step, taskId, attemptId, "polaris", reason), noteId: e.id });

      if (held?.route === null)
        return [note(MessageHold.match(held.hold, { NextAttempt: (h) => h.taskId }), null)];

      return message === undefined
        ? none
        : workerMessageAttempts(step.before, message)
            .filter(
              (a) =>
                !activeAttempt(a) &&
                !step.before.inputDeliveries.has(inputDeliveryKey(e.id, a.sessionId))
            )
            .map((a) => note(a.taskId, a.id));
    },
    LogbookNoted: (e) => [
      E.Note.make({
        ...base(step, e.taskId, e.attemptId, e.author, e.text, e.actor),
        noteId: e.id,
      }),
    ],
    // The rest change the graph or deliver something already recorded: no entry of their own.
    ConstellationStateChanged: () => none,
    LeadHandoverRequested: () => none,
    LeadHandoverCancelled: () => none,
    LeadChanged: () => none,
    LeadTargetChanged: () => none,
    TaskCanceled: () => none,
    TaskProposed: () => none,
    ProposalDeclined: () => none,
    AttemptStarted: () => none,
    AttemptBlocked: () => none,
    AttemptUnblocked: () => none,
    AttemptNudged: () => none,
    AttemptInterrupted: () => none,
    AttemptStale: () => none,
    AttemptFresh: () => none,
    GatePromoted: () => none,
    LeadNotified: () => none,
    WorkerInputDelivered: () => none,
    OperatorMessageHeld: () => none,
    OperatorMessageRouted: () => none,
    NavigatorAttached: () => none,
    NavigatorReleased: () => none,
    NavigatorWatched: () => none,
    LeadProseChecked: () => none,
    QuestionEscalated: () => none,
    AttemptRecoveryContinued: () => none,
    // A Loop's Rounds are the Loop's own record, not an entry on any one Task's Logbook.
    LoopChecked: () => none,
    LoopCheckStarted: () => none,
    LoopCheckSpawned: () => none,
    LoopCheckSettled: () => none,
    LoopRoundStarted: () => none,
    LoopExited: () => none,
    LoopStopped: () => none,
    LoopCapRaised: () => none,
    LoopTightened: () => none,
    LoopRecheckRequested: () => none,
    LoopEnded: () => none,
    LoopHandedUp: () => none,
  });

/** Number the Attempts this event brought into the graph, in the order the graph holds them. */
const numbered = (
  ordinals: LogbookFold["ordinals"],
  after: ConstellationRecord,
  sequence: Sequence
): LogbookFold["ordinals"] => {
  const fresh = after.graph.attempts.filter((a) => !ordinals.has(a.id));

  if (fresh.length === 0) return ordinals;

  const next = new Map(ordinals);

  for (const attempt of fresh) {
    const earlier = [...next.values()].filter((o) => o.taskId === attempt.taskId).length;
    next.set(attempt.id, { taskId: attempt.taskId, number: earlier + 1, sequence });
  }

  return next;
};

/** Remember which session gave each verdict this event recorded. */
const inspected = (
  inspectors: LogbookFold["inspectors"],
  before: ConstellationRecord,
  { event }: LogbookEvent,
  entries: ReadonlyArray<LogbookEntry>
): LogbookFold["inspectors"] => {
  if (!Predicate.isTagged(event, "InspectionRecorded")) return inspectors;
  const session = inspectionOf(before, event.attemptId)?.sessionId;

  return session === undefined
    ? inspectors
    : new Map([...inspectors, ...entries.map((entry) => [entry.id, session] as const)]);
};

/** One event folded: the next state, and the entries it added across every Task. */
export interface LogbookStep {
  readonly fold: LogbookFold;
  readonly entries: ReadonlyArray<LogbookEntry>;
}

export const stepLogbook = (fold: LogbookFold, envelope: LogbookEvent): LogbookStep => {
  const after = foldConstellation(fold.record, envelope.event, envelope.occurredAt);

  if (after === undefined) return { fold, entries: none };

  const ordinals = numbered(fold.ordinals, after, envelope.sequence);
  const before = fold.record ?? after;
  const entries = entriesOf({ before, after, ordinals, envelope });
  const inspectors = inspected(fold.inspectors, before, envelope, entries);

  return { fold: { record: after, ordinals, inspectors }, entries };
};

/** Fold a whole log, oldest first. */
export const foldLogbook = (
  envelopes: Iterable<LogbookEvent>,
  observe?: (
    before: ConstellationRecord,
    envelope: LogbookEvent,
    entries: ReadonlyArray<LogbookEntry>,
    after: ConstellationRecord
  ) => void
) => {
  let fold = emptyLogbook;
  const entries: Array<LogbookEntry> = [];

  for (const envelope of envelopes) {
    const step = stepLogbook(fold, envelope);

    const after = step.fold.record;

    if (observe !== undefined && after !== undefined)
      observe(fold.record ?? after, envelope, step.entries, after);
    fold = step.fold;
    entries.push(...step.entries);
  }

  return { fold, entries };
};

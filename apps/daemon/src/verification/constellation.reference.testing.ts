import {
  ConstellationEvent,
  LEAD_QUESTION_ATTEMPT_ID,
  type AttemptState,
  type TaskState,
  type ConstellationState,
  type DomainEvent,
  type TurnId,
} from "@polaris/protocol";
import type { ConstellationRecord } from "../store/constellation.ts";
import { graphEvent } from "../store/constellation.ts";
import { Predicate } from "effect";
import {
  foldReferenceLoop,
  referenceLoop,
  referenceStale,
  syncReferenceLoops,
} from "./constellation.loopReference.testing.ts";

export interface RefTask {
  id: string;
  deps: ReadonlyArray<string>;
  parent: string | null;
  kind: "task" | "gate";
  revision: number;
  canceled: boolean;
  /** A Loop's Round cap; null for a Task that is not a Loop. */
  cap: number | null;
  /** The one Round a fix Task belongs to; null for a fixed child. */
  round: number | null;
}

/** A Loop's Round counter (ADR 0122) and what each Round's check found. */
export interface RefLoop {
  taskId: string;
  cap: number;
  round: number;
  status: "running" | "exited" | "capped" | "unchecked" | "ended";
  verdicts: Map<number, "met" | "unmet" | "unrun">;
  /** The command run recorded for each Round and not yet read. */
  runs: Map<
    number,
    { id: string; attempts: ReadonlyArray<string>; head: string | null; spawned: boolean }
  >;
  handedUp: boolean;
}

export interface RefAttempt {
  id: string;
  taskId: string;
  sessionId: string;
  /** The Round of its Task's Loop it runs in; null outside a Loop. */
  round: number | null;
  state: AttemptState;
  revision: number;
  head: string | null;
  /** The Attempt revision the current Claim made; a review from then on saw it. */
  claimRevision: number | null;
  /** The Constellation revision that recorded the current Claim. */
  claimConstellationRevision: number | null;
  evidence: string | null;
  approved: string | null;
  handedUp: string | null;
  nudged: string | null;
  rejectionReason: string | null;
  rejectedBy: "lead" | "user" | "inspector" | null;
  failureKind: string | null;
  blockedOn: ReadonlyArray<string>;
  blockedReason: string | null;
  blockedAt: string | null;
  /** The Inspection of the current Claim (ADR 0119), with how it ended. */
  inspection: RefInspection | null;
}

export interface RefInspection {
  id: string;
  sessionId: string;
  head: string;
  accept: boolean;
  state: "pending" | "approved" | "accepted" | "sent_back" | "superseded" | "lost";
}

/** A worker's question, by who it is addressed to and what became of it (ADR 0124). */
export interface RefQuestion {
  attemptId: string;
  id: string;
  to: "lead" | "user";
  answeredBy: "user" | "lead" | "navigator" | null;
  escalated: boolean;
}

/** Who a command comes from, as the decider's binding names it. */
export type RefCaller =
  | { readonly kind: "user" }
  | { readonly kind: "session"; readonly sessionId: string };

type Delivery = Extract<ConstellationEvent, { _tag: "WorkerInputDelivered" }>;

export interface Reference {
  revision: number;
  state: ConstellationState;
  lead: string;
  tasks: Map<string, RefTask>;
  attempts: Map<string, RefAttempt>;
  promoted: Set<string>;
  pending: Set<string>;
  suppressed: Set<string>;
  delivered: Set<string>;
  /** Attempts an audit named as stalled slot holders; each is named once. */
  slotStalls: Set<string>;
  /** The attached Navigator (ADR 0124); null without one or once it is released. */
  navigator: string | null;
  finalNavigator: string | null;
  navigatorSignal: boolean;
  /** Whether a Navigator was ever attached: v1 has one per Constellation. */
  navigated: boolean;
  /** Only receipts for Navigator inputs taken by the active Lead can correlate a reply. */
  navigatorInputs: Set<string>;
  leadReceipts: Delivery[];
  /** Lead Turn ends not yet watched, and which ones are direct replies. */
  unwatched: Map<TurnId, { endedAt: string; reply: boolean; ceiling: boolean }>;
  deferredEnds: Map<TurnId, { sessionId: string; endedAt: string; inputs: string[] }>;
  outstandingInputs: Set<string>;
  unpreviewedEnds: Map<TurnId, { endedAt: string; ceiling: boolean }>;
  filedLeadQuestions: Set<TurnId>;
  kickoffId: TurnId | undefined;
  kickoffChangedByLead: boolean;
  externalUpdate: boolean;
  watched: Set<string>;
  /** Questions to the user asked under a Navigator and not yet covered by a Watch Turn. */
  routed: Set<string>;
  questions: Map<string, RefQuestion>;
  loops: Map<string, RefLoop>;
}

export const emptyReference = (): Reference => ({
  revision: 0,
  state: "planning",
  lead: "lead",
  tasks: new Map(),
  attempts: new Map(),
  promoted: new Set(),
  pending: new Set(),
  suppressed: new Set(),
  delivered: new Set(),
  slotStalls: new Set(),
  navigator: null,
  finalNavigator: null,
  navigatorSignal: false,
  navigated: false,
  navigatorInputs: new Set(),
  leadReceipts: [],
  unwatched: new Map(),
  deferredEnds: new Map(),
  outstandingInputs: new Set(),
  unpreviewedEnds: new Map(),
  filedLeadQuestions: new Set(),
  kickoffId: undefined,
  kickoffChangedByLead: false,
  externalUpdate: false,
  watched: new Set(),
  routed: new Set(),
  questions: new Map(),
  loops: new Map(),
});

const OPEN = new Set<ConstellationState>(["planning", "running", "paused"]);

const questionKey = (attemptId: string, questionId: string) =>
  JSON.stringify([attemptId, questionId]);

export const referenceQuestion = (ref: Reference, attemptId: string, questionId: string) =>
  ref.questions.get(questionKey(attemptId, questionId));

const callerRole = (ref: Reference, caller: RefCaller) => {
  if (caller.kind === "user") return "user";

  if (caller.sessionId === ref.lead) return "lead";

  return ref.navigator !== null && caller.sessionId === ref.navigator ? "navigator" : null;
};

/**
 * Whether the caller holds the authority to answer the question: the user always, the Lead a
 * question to the Lead, the attached Navigator a question to the user it has not escalated.
 */
export const referenceMayAnswer = (ref: Reference, question: RefQuestion, caller: RefCaller) => {
  const role = callerRole(ref, caller);

  if (role === "user") return true;

  if (question.to === "lead") return role === "lead";

  return role === "navigator" && !question.escalated;
};

/** A permission approval is the user's alone: no session, Lead or Navigator, answers one. */
export const referenceMayApprove = (caller: RefCaller) => caller.kind === "user";

/**
 * Where a question goes when it is asked. `live` is false while the Navigator is Dormant, Failed
 * or Limited: a question to the user then falls back to the user and stays the user's.
 */
export const referenceRoutedTo = (ref: Reference, question: RefQuestion, live: boolean) => {
  if (question.to === "lead") return "lead";

  return ref.navigator !== null && live && !question.escalated ? "navigator" : "user";
};

/** A question stays open while unanswered and its Attempt is working, blocked or in review. */
export const referenceOpen = (ref: Reference, question: RefQuestion) => {
  if (question.attemptId === LEAD_QUESTION_ATTEMPT_ID) return question.answeredBy === null;
  const state = ref.attempts.get(question.attemptId)?.state;

  return (
    question.answeredBy === null &&
    (state === "working" || state === "blocked" || state === "review")
  );
};

const attachNavigator = (ref: Reference, sessionId: string) => {
  if (ref.navigated) throw new Error("reference: a second Navigator");

  if (sessionId === ref.lead) throw new Error("reference: the Navigator is the Lead");

  if (!OPEN.has(ref.state)) throw new Error("reference: a Navigator attached to a closed graph");
  ref.navigator = sessionId;
  ref.navigated = true;
};

/** The reason names the closing state; the wire's "canceled" is reserved and never emitted. */
const releaseNavigator = (
  ref: Reference,
  sessionId: string,
  reason: string,
  finalWatch: boolean
) => {
  if (ref.navigator !== sessionId) throw new Error("reference: released a session not attached");

  if (reason !== ref.state) throw new Error("reference: release reason is not the closing state");
  ref.navigator = null;
  ref.routed.clear();

  if (finalWatch) ref.finalNavigator = sessionId;
  else ref.unwatched.clear();
};

/**
 * One Watch Turn takes the whole window: every Lead Turn that ended since the last one. With
 * none, a question must be pending. The log cannot show one that fell back, so any counts.
 */
const watch = (ref: Reference, navigator: string, turns: ReadonlyArray<TurnId>) => {
  if ((ref.navigator ?? ref.finalNavigator) !== navigator)
    throw new Error("reference: Watch Turn without its Navigator");

  if (
    turns.length === 0 &&
    ref.routed.size === 0 &&
    ref.finalNavigator === null &&
    !ref.navigatorSignal
  )
    throw new Error("reference: a Watch Turn with nothing pending");

  if (new Set(turns).size !== ref.unwatched.size)
    throw new Error("reference: a Watch Turn covers its whole window, once");
  ref.routed.clear();
  ref.finalNavigator = null;
  ref.navigatorSignal = false;
  ref.externalUpdate = false;

  for (const turn of turns) {
    if (!ref.unwatched.delete(turn)) throw new Error("reference: Lead Turn watched twice");
    ref.watched.add(turn);
  }
};

const escalate = (ref: Reference, attemptId: string, questionId: string) => {
  const question = referenceQuestion(ref, attemptId, questionId);

  if (question === undefined || question.to !== "user" || question.escalated)
    throw new Error("reference: only an open question to the user escalates, once");

  if (ref.navigator === null || !referenceOpen(ref, question))
    throw new Error("reference: escalation needs the Navigator and an open question");
  question.escalated = true;
};

const answer = (
  ref: Reference,
  attemptId: string,
  questionId: string,
  by: RefQuestion["answeredBy"]
) => {
  const question = referenceQuestion(ref, attemptId, questionId);

  if (question === undefined || !referenceOpen(ref, question))
    throw new Error("reference: answer to a question that is not open");

  const allowed =
    by === "user" ||
    (by === "lead" && question.to === "lead") ||
    (by === "navigator" && question.to === "user" && ref.navigator !== null && !question.escalated);

  if (!allowed) throw new Error(`reference: ${by} may not answer this question`);
  question.answeredBy = by;
};

const endLeadTurn = (ref: Reference, event: Extract<DomainEvent, { _tag: "TurnEnded" }>) => {
  const { id, sessionId, startedAt, endedAt, status, replyPreview, trigger, idleCompaction } =
    event.turn;

  if (sessionId !== ref.lead || endedAt === null || ref.watched.has(id) || ref.unwatched.has(id))
    return;

  const reply = ref.leadReceipts.some(
    (receipt) =>
      receipt.sessionId === sessionId &&
      (receipt.turnId === undefined ? receipt.at === startedAt : receipt.turnId === id)
  );

  const ownKickoff = ref.kickoffId === id && ref.kickoffChangedByLead;

  const significant =
    event.replyPreviewKnown !== true || status !== "completed" || ref.externalUpdate;

  const conversational = !ownKickoff && trigger == null && idleCompaction !== true;

  if (ref.kickoffId === id) ref.kickoffId = undefined;

  if (significant || reply || replyPreview != null)
    ref.unwatched.set(id, {
      endedAt,
      reply,
      ceiling: significant || (replyPreview != null && conversational),
    });
  else {
    if (event.replyWithoutPreview === true && !ref.filedLeadQuestions.has(id))
      ref.unpreviewedEnds.set(id, { endedAt, ceiling: conversational });

    if (ref.outstandingInputs.size > 0)
      ref.deferredEnds.set(id, { sessionId, endedAt, inputs: [...ref.outstandingInputs] });
  }
};

/** A still-open Lead Turn cannot join the digest, even if Continue reused its ID. */
const leadTurn = (ref: Reference, domain: DomainEvent) => {
  if (ref.navigator === null) return;

  if (Predicate.isTagged(domain, "TurnEnded")) endLeadTurn(ref, domain);

  if (Predicate.isTagged(domain, "TurnStarted") && domain.turn.sessionId === ref.lead) {
    ref.unwatched.delete(domain.turn.id);
    ref.deferredEnds.delete(domain.turn.id);
    ref.unpreviewedEnds.delete(domain.turn.id);
    ref.watched.delete(domain.turn.id);
  }
};

const finishProseChecks = (
  ref: Reference,
  checks: Extract<ConstellationEvent, { _tag: "LeadProseChecked" }>["ends"]
) => {
  for (const { turnId, endedAt, readableWithoutPreview } of checks) {
    const end = ref.unpreviewedEnds.get(turnId);

    if (end?.endedAt !== endedAt) continue;
    ref.unpreviewedEnds.delete(turnId);

    if (readableWithoutPreview && !ref.unwatched.has(turnId) && !ref.watched.has(turnId)) {
      ref.unwatched.set(turnId, { ...end, reply: false });
      ref.deferredEnds.delete(turnId);
    }
  }
};

const recordLeadReceipt = (ref: Reference, event: Delivery) => {
  if (ref.navigator === null || event.sessionId !== ref.lead || !ref.navigatorInputs.has(event.id))
    return;
  ref.leadReceipts.push(event);
  ref.outstandingInputs.delete(event.id);

  for (const [id, end] of ref.deferredEnds) {
    const matches =
      event.sessionId === end.sessionId && end.inputs.includes(event.id) && event.turnId === id;

    if (matches) ref.unwatched.set(id, { endedAt: end.endedAt, reply: true, ceiling: false });

    if (matches || end.inputs.every((input) => !ref.outstandingInputs.has(input)))
      ref.deferredEnds.delete(id);
  }

  const end = event.turnId === undefined ? undefined : ref.unwatched.get(event.turnId);

  if (end !== undefined) end.reply = true;
};

const refTask = (task: import("@polaris/protocol").Task): RefTask => ({
  id: task.id,
  deps: task.deps,
  parent: task.parent,
  kind: task.kind,
  revision: task.revision,
  canceled: task.canceled,
  cap: task.loop?.cap ?? null,
  round: task.round,
});

const refAttempt = (attempt: import("@polaris/protocol").Attempt): RefAttempt => ({
  id: attempt.id,
  taskId: attempt.taskId,
  sessionId: attempt.sessionId,
  round: attempt.round,
  state: attempt.state,
  revision: attempt.revision,
  head: attempt.claim?.head ?? null,
  claimRevision: attempt.claimRevision,
  claimConstellationRevision: attempt.claimConstellationRevision ?? null,
  evidence: attempt.evidence,
  approved: attempt.approvedByUserAt,
  handedUp: attempt.handedUpAt,
  nudged: attempt.nudgedAt,
  rejectionReason: attempt.rejectionReason,
  rejectedBy: attempt.rejectedBy ?? null,
  failureKind: attempt.failureKind,
  blockedOn: attempt.blockedOn,
  blockedReason: attempt.blockedReason,
  blockedAt: attempt.blockedAt,
  inspection:
    attempt.inspection == null
      ? null
      : {
          id: attempt.inspection.id,
          sessionId: attempt.inspection.sessionId,
          head: attempt.inspection.head,
          accept: attempt.inspection.accept,
          state: attempt.inspection.state,
        },
});

const patch = (
  ref: Reference,
  e: { readonly attemptId: string; readonly attemptRevision: number },
  change: Partial<RefAttempt>
) => {
  const old = ref.attempts.get(e.attemptId);

  if (old === undefined) throw new Error("reference: unknown attempt");
  ref.attempts.set(e.attemptId, { ...old, ...change, revision: e.attemptRevision });
};

/** An Inspection event names the Inspection its Attempt carries; any other is a fold error. */
const inspected = (
  ref: Reference,
  e: {
    readonly attemptId: string;
    readonly attemptRevision: number;
    readonly inspectionId: string;
  },
  state: RefInspection["state"]
) => {
  const inspection = ref.attempts.get(e.attemptId)?.inspection;

  if (inspection == null || inspection.id !== e.inspectionId || inspection.state !== "pending")
    throw new Error("reference: an Inspection ended that was not pending");
  patch(ref, e, { inspection: { ...inspection, state } });
};

const leadDecisionNotice = (ref: Reference, item: import("@polaris/protocol").NotificationItem) => {
  if (Predicate.isTagged(item, "Settled") && item.state === "rejected")
    return ref.attempts.get(item.attemptId)?.rejectedBy === "lead";

  return (
    Predicate.isTagged(item, "QuestionAnswered") &&
    referenceQuestion(ref, item.attemptId, item.questionId)?.answeredBy === "lead"
  );
};

const trackNavigatorNews = (ref: Reference, event: ConstellationEvent) => {
  if (ref.navigator === null) return;

  const from = ConstellationEvent.matchOrElse(
    event,
    {
      TaskDeclared: ({ by }) => by,
      TaskEdited: ({ by }) => by,
      TaskCanceled: ({ by }) => by,
      AttemptStarted: ({ by }) => by,
      AttemptAccepted: ({ by }) => by,
      AttemptRejected: ({ by }) => (by === "lead" ? "lead" : "user"),
      OperatorMessageSent: ({ by, target }) =>
        by === "navigator" && !Predicate.isTagged(target, "Lead") ? "user" : by,
      LogbookNoted: ({ author }) => (author === "lead" ? "lead" : "user"),
      NotificationQueued: ({ notification }) =>
        Predicate.isTagged(notification.item, "Question") ? "user" : null,
    },
    () => null
  );

  if (from === "lead") ref.kickoffChangedByLead = true;

  if (
    from === "user" ||
    Predicate.isTagged(event, "AttemptClaimed") ||
    Predicate.isTagged(event, "ClaimApproved") ||
    Predicate.isTagged(event, "AttemptBlocked") ||
    Predicate.isTagged(event, "AttemptFresh") ||
    Predicate.isTagged(event, "AttemptInterrupted") ||
    Predicate.isTagged(event, "AttemptProgressed") ||
    Predicate.isTagged(event, "AttemptSettled") ||
    Predicate.isTagged(event, "AttemptStale") ||
    Predicate.isTagged(event, "ConstellationStateChanged") ||
    Predicate.isTagged(event, "InspectionRecorded") ||
    Predicate.isTagged(event, "LoopRoundStarted") ||
    Predicate.isTagged(event, "LoopExited") ||
    Predicate.isTagged(event, "PeerMessage") ||
    Predicate.isTagged(event, "TaskProposed")
  )
    ref.externalUpdate = true;
};

/** Independent abstract fold: it retains only the state checked by the model properties. */
export const foldReference = (ref: Reference, events: ReadonlyArray<DomainEvent>) => {
  for (const domain of events) {
    const event = graphEvent(domain);

    leadTurn(ref, domain);

    if (event === null) continue;
    ref.revision = event.revision;
    trackNavigatorNews(ref, event);
    ConstellationEvent.match(event, {
      ConstellationStarted: (e) => {
        ref.state = e.constellation.state;
        ref.lead = e.constellation.leadSessionId;
      },
      ConstellationStateChanged: (e) => {
        ref.state = e.state;
      },
      LeadChanged: (e) => {
        if (e.to === ref.navigator) throw new Error("reference: the Navigator became the Lead");
        ref.lead = e.to;
      },
      LeadTargetChanged: () => {},
      TaskDeclared: (e) => {
        ref.tasks.set(e.task.id, refTask(e.task));
        syncReferenceLoops(ref);
      },
      TaskEdited: (e) => {
        ref.tasks.set(e.task.id, refTask(e.task));
        syncReferenceLoops(ref);
      },
      TaskCanceled: (e) => {
        const old = ref.tasks.get(e.taskId);

        if (old === undefined) throw new Error("reference: unknown task");
        ref.tasks.set(e.taskId, { ...old, canceled: true, revision: e.taskRevision });

        for (const [id, attempt] of ref.attempts)
          if (attempt.state === "blocked")
            ref.attempts.set(id, {
              ...attempt,
              blockedOn: attempt.blockedOn.filter((t) => t !== e.taskId),
            });
      },
      ProposalAccepted: (e) => {
        ref.tasks.set(e.task.id, refTask(e.task));
        syncReferenceLoops(ref);
      },
      TaskProposed: () => {},
      ProposalDeclined: () => {},
      AttemptStarted: (e) => {
        const loop = referenceLoop(ref, e.attempt.taskId);

        if ((loop?.round ?? null) !== e.attempt.round)
          throw new Error("reference: an Attempt started outside its Loop's current Round");
        ref.attempts.set(e.attempt.id, refAttempt(e.attempt));
      },
      AttemptProgressed: (e) => patch(ref, e, {}),
      AttemptClaimed: (e) =>
        patch(ref, e, {
          state: "review",
          head: e.claim.head,
          claimRevision: e.attemptRevision,
          claimConstellationRevision: e.revision,
          approved: null,
          handedUp: null,
          nudged: null,
        }),
      ClaimApproved: (e) => patch(ref, e, { approved: e.at }),
      ClaimHandedUp: (e) => patch(ref, e, { handedUp: e.at }),
      AttemptBlocked: (e) =>
        patch(ref, e, {
          state: "blocked",
          blockedOn: e.on,
          blockedReason: e.reason,
          blockedAt: e.at,
        }),
      AttemptUnblocked: (e) =>
        patch(ref, e, {
          state: "working",
          blockedOn: [],
          blockedReason: null,
          blockedAt: null,
          nudged: null,
        }),
      AttemptNudged: (e) => patch(ref, e, { nudged: e.at }),
      AttemptAccepted: (e) => patch(ref, e, { state: "accepted", evidence: e.evidence }),
      AttemptRejected: (e) =>
        patch(ref, e, { state: "rejected", rejectionReason: e.reason, rejectedBy: e.by ?? null }),
      AttemptSettled: (e) => {
        if ((e.outcome === "failed") === (e.failureKind === null))
          throw new Error("reference: a failed settle carries one kind, a lost settle none");
        patch(ref, e, { state: e.outcome, failureKind: e.failureKind });
      },
      GatePromoted: (e) => {
        if (ref.promoted.has(e.taskId)) throw new Error("reference: gate promoted twice");
        const task = ref.tasks.get(e.taskId);

        if (
          task === undefined ||
          referenceDeps(ref, task.id).some((dep) => !referenceDone(ref, dep))
        )
          throw new Error("reference: gate promoted without acceptance");
        ref.promoted.add(e.taskId);
        task.revision = e.taskRevision;
      },
      NotificationQueued: ({ notification }) => {
        const { id, item } = notification;

        if (ref.pending.has(id) || ref.suppressed.has(id) || ref.delivered.has(id))
          throw new Error("reference: duplicate notification");

        if (leadDecisionNotice(ref, item)) ref.suppressed.add(id);
        else ref.pending.add(id);

        if (Predicate.isTagged(item, "Question")) {
          const { attemptId, question, routedTo, leadTurnId } = item;

          if (leadTurnId != null) {
            ref.filedLeadQuestions.add(leadTurnId);
            ref.unpreviewedEnds.delete(leadTurnId);
          }

          // A question is routed as it is asked, only to the user's and only under a Navigator.
          if ((routedTo !== null) !== (question.to === "user" && ref.navigator !== null))
            throw new Error("reference: a question's routing does not match its Navigator");

          if (routedTo === "navigator") ref.routed.add(questionKey(attemptId, question.id));

          ref.questions.set(questionKey(attemptId, question.id), {
            attemptId,
            id: question.id,
            to: question.to,
            answeredBy: null,
            escalated: false,
          });
        }
      },
      LeadNotified: (e) => {
        if (e.leadSessionId !== ref.lead) throw new Error("reference: old lead delivery");

        if (e.items.length === 0 && e.audit === null) throw new Error("reference: empty delivery");

        for (const id of e.audit?.slots ?? []) {
          if (ref.slotStalls.has(id)) throw new Error("reference: slot stall named twice");
          ref.slotStalls.add(id);
        }

        for (const id of e.items) {
          if (!ref.pending.delete(id) && !ref.suppressed.delete(id))
            throw new Error("reference: duplicate delivery");
          ref.delivered.add(id);
        }
      },
      OperatorMessageSent: (e) => {
        if (e.by === "navigator") {
          ref.navigatorInputs.add(e.id);

          if (Predicate.isTagged(e.target, "Lead")) ref.outstandingInputs.add(e.id);
        }

        if (Predicate.isTagged(e.target, "Navigator")) {
          if (ref.navigator === null || (e.by !== "lead" && e.detectedQuestion === undefined))
            throw new Error(
              "reference: a Navigator message needs an attached Navigator and its Lead"
            );
          ref.navigatorSignal = true;

          if (e.detectedQuestion !== undefined)
            ref.unpreviewedEnds.delete(e.detectedQuestion.turnId);
        }

        // `by` is null only on logs older than the field, which had no Navigator.
        if (e.questionId != null && Predicate.isTagged(e.target, "Worker"))
          answer(ref, e.target.attemptId, e.questionId, e.by ?? "user");
        else if (e.questionId != null && Predicate.isTagged(e.target, "Lead"))
          answer(ref, LEAD_QUESTION_ATTEMPT_ID, e.questionId, e.by ?? "user");
      },
      OperatorMessageHeld: () => {},
      OperatorMessageRouted: () => {},
      OperatorMessageResolved: () => {},
      PeerMessage: () => {},
      NavigatorAttached: (e) => {
        attachNavigator(ref, e.sessionId);
        ref.kickoffId = e.kickoffTurnId;
      },
      NavigatorReleased: (e) => releaseNavigator(ref, e.sessionId, e.reason, e.finalWatch === true),
      LeadProseChecked: ({ ends }) => finishProseChecks(ref, ends),
      NavigatorWatched: (e) => {
        if (e.phase === undefined) watch(ref, e.navigatorSessionId, e.leadTurnIds);
      },
      QuestionEscalated: (e) => {
        escalate(ref, e.attemptId, e.questionId);
        ref.navigatorSignal = true;
      },
      LogbookNoted: () => {},
      InspectionStarted: (e) =>
        patch(ref, e, {
          inspection: {
            id: e.inspectionId,
            sessionId: e.sessionId,
            head: e.head,
            accept: e.accept,
            state: "pending",
          },
        }),
      InspectionRecorded: (e) => inspected(ref, e, e.route === "lead" ? "approved" : e.route),
      InspectionEnded: (e) => inspected(ref, e, e.cause === "lost" ? "lost" : "superseded"),
      LeadHandoverRequested: () => {},
      LeadHandoverCancelled: () => {},
      AttemptInterrupted: () => {},
      AttemptStale: () => {},
      AttemptFresh: () => {},
      WorkerInputDelivered: (e) => recordLeadReceipt(ref, e),
      AttemptRecoveryContinued: (e) => patch(ref, e, {}),
      LoopChecked: (e) => foldReferenceLoop(ref, e),
      LoopCheckStarted: (e) => foldReferenceLoop(ref, e),
      LoopCheckSpawned: (e) => foldReferenceLoop(ref, e),
      LoopCheckSettled: (e) => foldReferenceLoop(ref, e),
      LoopRoundStarted: (e) => foldReferenceLoop(ref, e),
      LoopExited: (e) => foldReferenceLoop(ref, e),
      LoopStopped: (e) => foldReferenceLoop(ref, e),
      LoopCapRaised: (e) => foldReferenceLoop(ref, e),
      LoopRecheckRequested: (e) => foldReferenceLoop(ref, e),
      LoopEnded: (e) => foldReferenceLoop(ref, e),
      LoopHandedUp: (e) => foldReferenceLoop(ref, e),
    });
  }

  // A decision that completes or archives releases the Navigator with it.
  if (ref.navigator !== null && !OPEN.has(ref.state))
    throw new Error("reference: a closed graph kept its Navigator");
};

export const latest = (ref: Reference, taskId: string) =>
  [...ref.attempts.values()].findLast((a) => a.taskId === taskId);

export const observeReference = (ref: Reference) => ({
  revision: ref.revision,
  state: ref.state,
  lead: ref.lead,
  tasks: [...ref.tasks.values()],
  attempts: [...ref.attempts.values()],
  promoted: [...ref.promoted],
  pending: [...ref.pending],
  delivered: [...ref.delivered],
  navigator: ref.navigator,
  loops: [...ref.loops.values()].map((loop) => ({
    taskId: loop.taskId,
    cap: loop.cap,
    round: loop.round,
    status: loop.status,
    handedUp: loop.handedUp,
  })),
});

export const observeFold = (record: ConstellationRecord) => ({
  revision: record.graph.revision,
  state: record.graph.state,
  lead: String(record.graph.leadSessionId),
  tasks: record.graph.tasks.map(refTask),
  attempts: record.graph.attempts.map(refAttempt),
  promoted: [...record.promoted].map(String),
  pending: record.graph.pendingNotifications.map((n) => n.id),
  delivered: [...record.delivered],
  navigator:
    record.graph.navigatorSessionId == null ? null : String(record.graph.navigatorSessionId),
  loops: record.graph.loops.map((loop) => ({
    taskId: String(loop.taskId),
    cap: loop.cap,
    round: loop.round,
    status: loop.status,
    handedUp: loop.handedUpAt !== null,
  })),
});

export const referenceDone = (ref: Reference, taskId: string): boolean => {
  const task = ref.tasks.get(taskId);

  if (task === undefined || task.canceled) return false;

  const children = [...ref.tasks.values()].filter(
    (child) => child.parent === taskId && !child.canceled
  );

  if (children.length === 0) {
    const attempt = latest(ref, taskId);

    return attempt?.state === "accepted" && !referenceStale(ref, taskId, attempt.round);
  }

  const loop = ref.loops.get(taskId);

  if (loop !== undefined && loop.status !== "ended") return loop.status === "exited";

  return (
    referenceDeps(ref, taskId).every((dep) => referenceDone(ref, dep)) &&
    children.every((child) => referenceDone(ref, child.id))
  );
};

export const referenceDeps = (ref: Reference, taskId: string): ReadonlyArray<string> => {
  const result = new Set<string>();
  let task = ref.tasks.get(taskId);

  while (task !== undefined) {
    for (const dep of task.deps) result.add(dep);
    task = task.parent === null ? undefined : ref.tasks.get(task.parent);
  }

  return [...result];
};

export const referenceState = (ref: Reference, taskId: string): TaskState => {
  const task = ref.tasks.get(taskId);

  if (task === undefined || task.canceled) return "canceled";
  const children = [...ref.tasks.values()].filter((t) => t.parent === taskId && !t.canceled);
  const ready = referenceDeps(ref, taskId).every((dep) => referenceDone(ref, dep));

  if (children.length === 0) {
    const attempt = latest(ref, taskId);

    const stale = attempt !== undefined && referenceStale(ref, taskId, attempt.round);

    if (attempt === undefined || stale || attempt.state === "rejected")
      return ready ? "ready" : "waiting";

    return attempt.state === "accepted" ? "done" : attempt.state;
  }

  const loop = ref.loops.get(taskId);

  if (loop?.status === "exited") return "done";

  if (loop?.status === "capped" || loop?.status === "unchecked") return "blocked";
  const rolled = referenceRolled(ref, taskId, ready);

  return loop?.status === "running" && rolled === "done" ? "working" : rolled;
};

const referenceRolled = (ref: Reference, taskId: string, ready: boolean): TaskState => {
  const children = [...ref.tasks.values()].filter((t) => t.parent === taskId && !t.canceled);
  const states = children.map((child) => referenceState(ref, child.id));

  if (states.some((state) => ["working", "review", "blocked"].includes(state))) return "working";

  if (!ready) return "waiting";

  if (states.every((state) => state === "done")) return "done";

  return states.includes("ready") ? "ready" : "waiting";
};

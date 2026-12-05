import {
  ConstellationEvent,
  type AttemptState,
  type TaskState,
  type ConstellationState,
  type DomainEvent,
} from "@polaris/protocol";
import type { ConstellationRecord } from "../store/constellation.ts";
import { graphEvent } from "../store/constellation.ts";
import { Predicate } from "effect";

export interface RefTask {
  id: string;
  deps: ReadonlyArray<string>;
  parent: string | null;
  kind: "task" | "gate";
  revision: number;
  canceled: boolean;
}

export interface RefAttempt {
  id: string;
  taskId: string;
  sessionId: string;
  state: AttemptState;
  revision: number;
  head: string | null;
  /** The Attempt revision the current Claim made; a review from then on saw it. */
  claimRevision: number | null;
  evidence: string | null;
  approved: string | null;
  handedUp: string | null;
  nudged: string | null;
  rejectionReason: string | null;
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

/** A worker's question, by who it is addressed to and what became of it (ADR 0122). */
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

export interface Reference {
  revision: number;
  state: ConstellationState;
  lead: string;
  tasks: Map<string, RefTask>;
  attempts: Map<string, RefAttempt>;
  promoted: Set<string>;
  pending: Set<string>;
  delivered: Set<string>;
  /** Attempts an audit named as stalled slot holders; each is named once. */
  slotStalls: Set<string>;
  /** The attached Navigator (ADR 0122); null without one or once it is released. */
  navigator: string | null;
  /** Whether a Navigator was ever attached: v1 has one per Constellation. */
  navigated: boolean;
  /** Lead Turns that ended since the last Watch Turn, while a Navigator is attached. */
  unwatched: Set<string>;
  watched: Set<string>;
  /** Questions to the user asked under a Navigator and not yet covered by a Watch Turn. */
  routed: Set<string>;
  questions: Map<string, RefQuestion>;
}

export const emptyReference = (): Reference => ({
  revision: 0,
  state: "planning",
  lead: "lead",
  tasks: new Map(),
  attempts: new Map(),
  promoted: new Set(),
  pending: new Set(),
  delivered: new Set(),
  slotStalls: new Set(),
  navigator: null,
  navigated: false,
  unwatched: new Set(),
  watched: new Set(),
  routed: new Set(),
  questions: new Map(),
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
const releaseNavigator = (ref: Reference, sessionId: string, reason: string) => {
  if (ref.navigator !== sessionId) throw new Error("reference: released a session not attached");

  if (reason !== ref.state) throw new Error("reference: release reason is not the closing state");
  ref.navigator = null;
  ref.unwatched.clear();
  ref.routed.clear();
};

/**
 * One Watch Turn takes the whole window: every Lead Turn that ended since the last one. With
 * none, a question must be pending. The log cannot show one that fell back, so any counts.
 */
const watch = (ref: Reference, navigator: string, turns: ReadonlyArray<string>) => {
  if (ref.navigator !== navigator) throw new Error("reference: Watch Turn without its Navigator");

  if (turns.length === 0 && ref.routed.size === 0)
    throw new Error("reference: a Watch Turn with nothing pending");

  if (new Set(turns).size !== ref.unwatched.size)
    throw new Error("reference: a Watch Turn covers its whole window, once");
  ref.routed.clear();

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

/** Lead Turns are Session events: one that ends under a Navigator opens or joins its window. */
const leadTurnEnded = (ref: Reference, domain: DomainEvent) => {
  if (!Predicate.isTagged(domain, "TurnEnded")) return;

  if (ref.navigator === null || domain.turn.sessionId !== ref.lead) return;

  if (!ref.watched.has(domain.turn.id)) ref.unwatched.add(domain.turn.id);
};

const refTask = (task: import("@polaris/protocol").Task): RefTask => ({
  id: task.id,
  deps: task.deps,
  parent: task.parent,
  kind: task.kind,
  revision: task.revision,
  canceled: task.canceled,
});

const refAttempt = (attempt: import("@polaris/protocol").Attempt): RefAttempt => ({
  id: attempt.id,
  taskId: attempt.taskId,
  sessionId: attempt.sessionId,
  state: attempt.state,
  revision: attempt.revision,
  head: attempt.claim?.head ?? null,
  claimRevision: attempt.claimRevision,
  evidence: attempt.evidence,
  approved: attempt.approvedByUserAt,
  handedUp: attempt.handedUpAt,
  nudged: attempt.nudgedAt,
  rejectionReason: attempt.rejectionReason,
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

/** Independent abstract fold: it retains only the state checked by the model properties. */
export const foldReference = (ref: Reference, events: ReadonlyArray<DomainEvent>) => {
  for (const domain of events) {
    const event = graphEvent(domain);

    leadTurnEnded(ref, domain);

    if (event === null) continue;
    ref.revision = event.revision;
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
      TaskDeclared: (e) => {
        ref.tasks.set(e.task.id, refTask(e.task));
      },
      TaskEdited: (e) => {
        ref.tasks.set(e.task.id, refTask(e.task));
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
      },
      TaskProposed: () => {},
      ProposalDeclined: () => {},
      AttemptStarted: (e) => {
        ref.attempts.set(e.attempt.id, refAttempt(e.attempt));
      },
      AttemptProgressed: (e) => patch(ref, e, {}),
      AttemptClaimed: (e) =>
        patch(ref, e, {
          state: "review",
          head: e.claim.head,
          claimRevision: e.attemptRevision,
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
      AttemptRejected: (e) => patch(ref, e, { state: "rejected", rejectionReason: e.reason }),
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
      NotificationQueued: (e) => {
        if (ref.pending.has(e.notification.id) || ref.delivered.has(e.notification.id))
          throw new Error("reference: duplicate notification");
        ref.pending.add(e.notification.id);

        if (Predicate.isTagged(e.notification.item, "Question")) {
          const { attemptId, question, routedTo } = e.notification.item;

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
          if (!ref.pending.delete(id)) throw new Error("reference: duplicate delivery");
          ref.delivered.add(id);
        }
      },
      OperatorMessageSent: (e) => {
        // `by` is null only on logs older than the field, which had no Navigator.
        if (e.questionId != null && Predicate.isTagged(e.target, "Worker"))
          answer(ref, e.target.attemptId, e.questionId, e.by ?? "user");
      },
      OperatorMessageResolved: () => {},
      PeerMessage: () => {},
      NavigatorAttached: (e) => attachNavigator(ref, e.sessionId),
      NavigatorReleased: (e) => releaseNavigator(ref, e.sessionId, e.reason),
      NavigatorWatched: (e) => watch(ref, e.navigatorSessionId, e.leadTurnIds),
      QuestionEscalated: (e) => escalate(ref, e.attemptId, e.questionId),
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
      WorkerInputDelivered: () => {},
      AttemptRecoveryContinued: (e) => patch(ref, e, {}),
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
});

export const referenceDone = (ref: Reference, taskId: string): boolean => {
  const task = ref.tasks.get(taskId);

  if (task === undefined || task.canceled) return false;

  const children = [...ref.tasks.values()].filter(
    (child) => child.parent === taskId && !child.canceled
  );

  return children.length > 0
    ? referenceDeps(ref, taskId).every((dep) => referenceDone(ref, dep)) &&
        children.every((child) => referenceDone(ref, child.id))
    : latest(ref, taskId)?.state === "accepted";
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

    if (attempt?.state === "accepted") return "done";

    if (attempt !== undefined && attempt.state !== "rejected") return attempt.state;

    return ready ? "ready" : "waiting";
  }

  const states = children.map((child) => referenceState(ref, child.id));

  if (states.some((state) => ["working", "review", "blocked"].includes(state))) return "working";

  if (!ready) return "waiting";

  if (states.every((state) => state === "done")) return "done";

  return states.includes("ready") ? "ready" : "waiting";
};

import {
  ConstellationEvent,
  type AttemptState,
  type TaskState,
  type ConstellationState,
  type DomainEvent,
} from "@polaris/protocol";
import type { ConstellationRecord } from "../store/constellation.ts";
import { graphEvent } from "../store/constellation.ts";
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
  delivered: new Set(),
  slotStalls: new Set(),
  loops: new Map(),
});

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
      OperatorMessageSent: () => {},
      OperatorMessageHeld: () => {},
      OperatorMessageRouted: () => {},
      OperatorMessageResolved: () => {},
      PeerMessage: () => {},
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

/** A Constellation as a pair's worker may read it while its review Task runs (ENG-1102). */
import {
  Attempt,
  Constellation,
  ConstellationGraphSlice,
  ConstellationEvent,
  type MessageTarget,
  ConstellationRejected,
  type TaskId,
  TaskProjection,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { attemptData, graphData } from "../data.ts";
import { eventTask } from "../statusView.ts";
import { seenLoops } from "./seenLoops.ts";
import type { PairingVisibility } from "./visibility.ts";

/** A sibling pair's Attempt with what its worker and its reviewers wrote left out. */
const withheldAttempt = (attempt: Attempt): Attempt =>
  new Attempt({
    ...attemptData(attempt),
    claim: null,
    claimRevision: null,
    claimConstellationRevision: null,
    previousClaimHead: null,
    receipts: [],
    failedChecks: [],
    acceptFindings: [],
    handedUpReason: null,
    rejectionReason: null,
    inspection: null,
    settleReason: null,
    blockedReason: attempt.blockedReason == null ? attempt.blockedReason : "held",
  });

/** What the Lead is told and hands over: it quotes every worker's Claims and questions. */
const forTheLead = ConstellationEvent.isAnyOf([
  "NotificationQueued",
  "LeadNotified",
  "LeadHandoverRequested",
  "LeadHandoverCancelled",
  "LeadChanged",
]);

/** A message to the Lead, or to a sibling pair's worker: not one to every worker, or to another Task's. */
const heldMessage = (target: MessageTarget, attempts: ReadonlySet<Attempt["id"]>) =>
  Predicate.isTagged(target, "Lead") ||
  Predicate.isTagged(target, "Navigator") ||
  (Predicate.isTagged(target, "Worker") && attempts.has(target.attemptId));

/** The sibling pairs' worker Tasks in this graph; empty when the caller sees it all. */
export const withheldTasks = (
  visibility: PairingVisibility,
  record: ConstellationRecord
): ReadonlySet<TaskId> =>
  new Set(
    visibility.sides.length === 0
      ? []
      : record.graph.tasks.flatMap((task) =>
          visibility.hidesTask(record.graph.id, task.id) ? [task.id] : []
        )
  );

const attemptsOf = (record: ConstellationRecord, withheld: ReadonlySet<TaskId>) =>
  new Set(record.graph.attempts.flatMap((a) => (withheld.has(a.taskId) ? [a.id] : [])));

/**
 * The record as the caller may read it: its sibling pairs' Attempts keep their state and lose
 * their Claim, reasons and Inspection, and their questions, progress, proposals and messages are
 * left out, with the Lead's digests and handovers and what the graph's Loops read (`seenLoops`).
 */
export const seenRecord = (
  visibility: PairingVisibility,
  record: ConstellationRecord
): ConstellationRecord => {
  const withheld = withheldTasks(visibility, record);
  const loops = seenLoops(visibility, record.graph);

  if (withheld.size === 0)
    return loops === record.graph.loops
      ? record
      : { ...record, graph: new Constellation({ ...graphData(record.graph), loops }) };

  const attempts = attemptsOf(record, withheld);

  return {
    ...record,
    graph: new Constellation({
      ...graphData(record.graph),
      attempts: record.graph.attempts.map((a) => (attempts.has(a.id) ? withheldAttempt(a) : a)),
      openQuestions: record.graph.openQuestions.filter((q) => !attempts.has(q.attemptId)),
      // The Lead's queue quotes Claims, questions and messages; a worker needs none of it.
      pendingNotifications: [],
      loops,
    }),
    // Nor of its digests and handovers, which carry the same.
    digests: [],
    handovers: [],
    progress: new Map([...record.progress].filter(([attemptId]) => !attempts.has(attemptId))),
    proposals: new Map([...record.proposals].filter(([, p]) => !attempts.has(p.by))),
    messages: new Map([...record.messages].filter(([, m]) => !heldMessage(m.target, attempts))),
  };
};

/**
 * Whether a graph event is kept from a pair's worker: one about a sibling pair's Task, one of
 * the Lead's queue or handover, or a message to the Lead or to a sibling.
 */
export const withheldAttempts = attemptsOf;

export const withheldEvent = (
  record: ConstellationRecord,
  withheld: ReadonlySet<TaskId>,
  event: ConstellationEvent
): boolean => {
  if (withheld.size === 0) return false;

  const task = eventTask(record, event);

  if ((task !== null && withheld.has(task)) || forTheLead(event)) return true;

  return (
    Predicate.isTagged(event, "OperatorMessageSent") &&
    heldMessage(event.target, attemptsOf(record, withheld))
  );
};

/** A sibling pair's projection without what its worker is doing now. */
export const seenProjections = (
  withheld: ReadonlySet<TaskId>,
  projections: ReadonlyArray<TaskProjection>
): ReadonlyArray<TaskProjection> =>
  withheld.size === 0
    ? projections
    : projections.map((p) =>
        withheld.has(p.taskId)
          ? new TaskProjection({
              taskId: p.taskId,
              state: p.state,
              latestAttemptId: p.latestAttemptId,
              blockedBy: p.blockedBy,
              children: p.children,
              gatePromoted: p.gatePromoted,
              stale: p.stale,
              branchFetched: p.branchFetched,
              liveness: null,
            })
          : p
      );

/** A refusal whose graph slice shows a sibling pair no more than status would. */
export const seenRejection = (
  visibility: PairingVisibility,
  record: ConstellationRecord | undefined,
  error: ConstellationRejected
): ConstellationRejected => {
  const slice = error.graph;

  if (record === undefined || slice === null) return error;

  const withheld = withheldTasks(visibility, record);

  if (withheld.size === 0) return error;

  return new ConstellationRejected({
    findings: error.findings,
    revision: error.revision,
    graph: new ConstellationGraphSlice({
      constellationId: slice.constellationId,
      revision: slice.revision,
      tasks: slice.tasks,
      attempts: slice.attempts.map((a) => (withheld.has(a.taskId) ? withheldAttempt(a) : a)),
      projections: seenProjections(withheld, slice.projections),
    }),
  });
};

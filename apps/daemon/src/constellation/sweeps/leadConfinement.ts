/**
 * A Lead seat held by a pair of running paired Sweeps (V-422): it leads nothing its pairing hides.
 * Pure: the fold, a command and its binding in; one fixed refusal or null out.
 */
import {
  type AttemptId,
  type ConstellationCommand,
  type PlanOperation,
  type TaskId,
  type WorkerPlacement,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { ancestors } from "../parents.ts";
import { pairedOf, pairOf } from "./declare.ts";
import { type PairingVisibility, pairingVisibility } from "./visibility.ts";

export interface LeadRefusal {
  readonly code: "E-SWEEP-INDEPENDENT";
  readonly message: string;
  readonly fix: string;
}

interface Scope {
  readonly record: ConstellationRecord;
  readonly visibility: PairingVisibility;
}

/** A sibling pair's Task, a review the caller is a pair of, or a Task above such a review. */
const hiddenTask = ({ record, visibility }: Scope, taskId: TaskId | null | undefined) => {
  if (taskId == null) return false;
  const { graph } = record;

  return (
    visibility.hidesTask(graph.id, taskId) ||
    visibility.sides.some(
      (side) =>
        side.constellationId === graph.id &&
        (side.review === taskId || ancestors(graph.tasks, side.review).has(taskId))
    )
  );
};

/** An Attempt's Task; an Attempt this graph doesn't hold is answered as a hidden one. */
const hiddenAttempt = (scope: Scope, attemptId: AttemptId | undefined) => {
  const attempt = scope.record.graph.attempts.find((one) => one.id === attemptId);

  return attempt === undefined || hiddenTask(scope, attempt.taskId);
};

const hiddenPlacement = (scope: Scope, placement: WorkerPlacement | null | undefined) =>
  placement != null &&
  Predicate.isTagged(placement, "Existing") &&
  scope.visibility.hidesSession(placement.sessionId);

const hiddenOperation = (scope: Scope, operation: PlanOperation) =>
  Match.valueTags(operation, {
    Add: ({ task }) =>
      hiddenTask(scope, task.parent) ||
      (task.deps ?? []).some((dep) => scope.visibility.hidesTask(scope.record.graph.id, dep)),
    Edit: ({ taskId, task }) =>
      hiddenTask(scope, taskId) ||
      hiddenTask(scope, task.parent) ||
      (task.deps ?? []).some((dep) => scope.visibility.hidesTask(scope.record.graph.id, dep)),
    Cancel: ({ taskId }) => hiddenTask(scope, taskId),
  });

/** Whether `command` reaches anything the caller's pairing hides. */
const reachesHidden = (scope: Scope, command: ConstellationCommand): boolean =>
  Match.valueTags(command, {
    Plan: ({ operations }) => operations.some((operation) => hiddenOperation(scope, operation)),
    // Dispatching every ready Task would reach the sibling pairs: name the Tasks instead.
    Dispatch: ({ tasks, defaultWorker }) =>
      tasks === undefined ||
      tasks.length === 0 ||
      hiddenPlacement(scope, defaultWorker) ||
      tasks.some(
        ({ taskId, worker }) => hiddenTask(scope, taskId) || hiddenPlacement(scope, worker)
      ),
    Review: ({ attemptId }) => hiddenAttempt(scope, attemptId),
    Answer: ({ action }) =>
      Match.valueTags(action, {
        Question: ({ attemptId }) => hiddenAttempt(scope, attemptId),
        Proposal: ({ proposalId }) =>
          hiddenAttempt(scope, scope.record.proposals.get(proposalId)?.by),
      }),
    Escalate: ({ attemptId }) => hiddenAttempt(scope, attemptId),
    Message: ({ target }) =>
      Match.valueTags(target, {
        Lead: () => false,
        Navigator: () => false,
        Worker: ({ attemptId }) => hiddenAttempt(scope, attemptId),
        All: () => true,
      }),
    Note: ({ taskId }) => hiddenTask(scope, taskId),
    Loop: ({ taskId }) => hiddenTask(scope, taskId),
    // Pausing, completing or archiving the graph stops or ends the sibling pairs' Round.
    SetState: ({ action }) => !Predicate.isTagged(action, "HandOver"),
    Retarget: () => false,
    LeadAsk: () => false,
    Inspect: () => false,
    WorkerBlock: () => false,
    WorkerClaim: () => false,
    WorkerAsk: () => false,
    WorkerProgress: () => false,
    WorkerPropose: () => false,
    WorkerMessage: () => false,
  });

/**
 * The refusal for a session that is a pair of this graph's running paired Sweeps and commands
 * anything they hide: the same words whatever the target, before any revision or state check.
 */
export const confinedLeadRefusal = (
  record: ConstellationRecord,
  command: ConstellationCommand,
  binding: ConstellationBinding
): LeadRefusal | null => {
  if (binding.kind !== "session") return null;
  const visibility = pairingVisibility(new Map([[record.graph.id, record]]), binding.sessionId);
  const sides = visibility.sides.filter((side) => side.constellationId === record.graph.id);

  if (sides.length === 0 || !reachesHidden({ record, visibility }, command)) return null;
  const reviews = [...new Set(sides.map((side) => side.review))].join(", ");

  return {
    code: "E-SWEEP-INDEPENDENT",
    message: `This session is a pair of ${reviews}'s paired Sweeps: it leads none of their other pairs' work until ${reviews} settles`,
    fix: `Lead only your own pair's Tasks, hand the Lead seat over, or wait for ${reviews} to settle.`,
  };
};

/** The Lead's own session dispatched as a pair of a paired Sweeps review Task in its graph. */
export const leadAsPairRefusal = (
  record: ConstellationRecord,
  command: ConstellationCommand
): LeadRefusal | null => {
  if (!Predicate.isTagged(command, "Dispatch")) return null;
  const { graph } = record;

  const lead = (placement: WorkerPlacement | null | undefined) =>
    placement != null &&
    Predicate.isTagged(placement, "Existing") &&
    placement.sessionId === graph.leadSessionId;

  const pairTask = (taskId: TaskId) => {
    const task = graph.tasks.find((t) => t.id === taskId);

    return pairOf(task) !== null || pairedOf(task) !== null;
  };

  // An omitted `tasks` decodes as none: every ready Task, each on `defaultWorker`.
  const named: ReadonlyArray<{ readonly taskId: TaskId; readonly worker: WorkerPlacement | null }> =
    command.tasks === undefined || command.tasks.length === 0
      ? graph.tasks.map((task) => ({ taskId: task.id, worker: null }))
      : command.tasks;

  const reused = named.some(
    ({ taskId, worker }) => pairTask(taskId) && lead(worker ?? command.defaultWorker)
  );

  return reused
    ? {
        code: "E-SWEEP-INDEPENDENT",
        message: "The Lead's own session can't sweep as a pair: each pair works alone",
        fix: "Dispatch the pair Task to a new session.",
      }
    : null;
};

import type { Attempt, Constellation, Task, TaskDefinition, TaskPatch } from "@polaris/protocol";
import { Struct } from "effect";

export const taskData = (task: TaskDefinition) => ({
  id: task.id,
  title: task.title,
  kind: task.kind,
  deps: task.deps,
  area: task.area,
  brief: task.brief,
  criteria: task.criteria,
  suggested: task.suggested,
  group: task.group,
  parent: task.parent,
  inspect: task.inspect,
  loop: task.loop,
  sweep: task.sweep,
  final: task.final,
});

/** A declared Task's own fields: its definition and the Round a fix Task belongs to. */
export const declaredTaskData = (task: Task) => ({ ...taskData(task), round: task.round });

/** An Edit's patch over the current Task: omitted keeps, null or [] clears (ENG-412). */
export const patchedTaskData = (task: Task, patch: TaskPatch) => {
  const current = declaredTaskData(task);

  return {
    ...current,
    title: patch.title ?? current.title,
    kind: patch.kind ?? current.kind,
    deps: patch.deps === undefined ? current.deps : (patch.deps ?? []),
    area: patch.area === undefined ? current.area : (patch.area ?? []),
    brief: patch.brief === undefined ? current.brief : (patch.brief ?? ""),
    criteria: patch.criteria === undefined ? current.criteria : (patch.criteria ?? []),
    suggested: patch.suggested === undefined ? current.suggested : patch.suggested,
    group: patch.group === undefined ? current.group : patch.group,
    parent: patch.parent === undefined ? current.parent : patch.parent,
    inspect: patch.inspect === undefined ? current.inspect : patch.inspect,
    loop: patch.loop === undefined ? current.loop : patch.loop,
    final: patch.final ?? current.final,
  };
};

export const attemptData = (attempt: Attempt) => ({
  id: attempt.id,
  taskId: attempt.taskId,
  revision: attempt.revision,
  cause: attempt.cause,
  by: attempt.by,
  sessionId: attempt.sessionId,
  hostId: attempt.hostId,
  ...Struct.pick(attempt, ["workerHarness"]),
  worktree: attempt.worktree,
  branch: attempt.branch,
  base: attempt.base,
  round: attempt.round,
  dispatchedInLoop: attempt.dispatchedInLoop,
  startupSetup: attempt.startupSetup,
  state: attempt.state,
  claim: attempt.claim,
  mergedHead: attempt.mergedHead,
  acceptedInLoop: attempt.acceptedInLoop,
  receipts: attempt.receipts,
  evidence: attempt.evidence,
  acceptFindings: attempt.acceptFindings,
  failedChecks: attempt.failedChecks,
  claimedAt: attempt.claimedAt,
  claimRevision: attempt.claimRevision,
  claimConstellationRevision: attempt.claimConstellationRevision,
  previousClaimHead: attempt.previousClaimHead,
  approvedByUserAt: attempt.approvedByUserAt,
  handedUpAt: attempt.handedUpAt,
  handedUpReason: attempt.handedUpReason,
  rejectionReason: attempt.rejectionReason,
  rejectedBy: attempt.rejectedBy,
  inspection: attempt.inspection,
  reviewedBy: attempt.reviewedBy,
  nudgedAt: attempt.nudgedAt,
  settleReason: attempt.settleReason,
  failureKind: attempt.failureKind,
  resetsAt: attempt.resetsAt,
  blockedOn: attempt.blockedOn,
  blockedReason: attempt.blockedReason,
  blockedAt: attempt.blockedAt,
  startedAt: attempt.startedAt,
  endedAt: attempt.endedAt,
});

export const graphData = (graph: Constellation) => ({
  id: graph.id,
  workspaceId: graph.workspaceId,
  hostId: graph.hostId,
  leadSessionId: graph.leadSessionId,
  navigatorSessionId: graph.navigatorSessionId,
  leadBranch: graph.leadBranch,
  leadCheckout: graph.leadCheckout,
  name: graph.name,
  state: graph.state,
  pausedBy: graph.pausedBy,
  pausedStarts: graph.pausedStarts,
  revision: graph.revision,
  settings: graph.settings,
  tasks: graph.tasks,
  attempts: graph.attempts,
  pendingNotifications: graph.pendingNotifications,
  openQuestions: graph.openQuestions,
  loops: graph.loops,
  createdAt: graph.createdAt,
  updatedAt: graph.updatedAt,
});

export const graphStateData = (
  graph: Constellation,
  state: Constellation["state"],
  pausedBy: Constellation["pausedBy"]
) => ({
  ...graphData(graph),
  state,
  pausedBy,
  pausedStarts: state === "paused" && graph.state === "paused" ? graph.pausedStarts : undefined,
});

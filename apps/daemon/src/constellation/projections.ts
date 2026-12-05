import {
  type Attempt,
  type Constellation,
  type Task,
  TaskProjection,
  type AttemptId,
  type WorkerLiveness,
} from "@polaris/protocol";
import { Match } from "effect";
import { loopOf, staleRound } from "./loop/model.ts";
import { childTasks, effectiveDeps } from "./parents.ts";
import type { ConstellationRecord } from "../store/constellation.ts";

export const latestAttempt = (graph: Constellation, taskId: Task["id"]) =>
  graph.attempts.findLast((attempt) => attempt.taskId === taskId);

export const activeAttempt = (attempt: Attempt) =>
  attempt.state === "working" || attempt.state === "blocked" || attempt.state === "review";

export const accepted = (graph: Constellation, taskId: Task["id"]): boolean => {
  const task = graph.tasks.find((t) => t.id === taskId);

  if (task === undefined || task.canceled) return false;
  const children = childTasks(graph.tasks, taskId).filter((child) => !child.canceled);

  if (children.length === 0) {
    const attempt = latestAttempt(graph, taskId);

    return attempt?.state === "accepted" && !staleRound(graph, task, attempt);
  }

  // A Loop is accepted when its exit condition held; an ended one reads as a plain Parent.
  const loop = loopOf(graph, taskId);

  if (loop !== undefined && loop.status !== "ended") return loop.status === "exited";

  return (
    effectiveDeps(graph.tasks, taskId).every((dep) => accepted(graph, dep)) &&
    children.every((child) => accepted(graph, child.id))
  );
};

/** A Loop's own state: done once exited, blocked while stopped, else its Round's roll-up. */
const loopState = (
  status: NonNullable<ReturnType<typeof loopOf>>["status"],
  rolled: TaskProjection["state"]
): TaskProjection["state"] =>
  Match.value(status).pipe(
    Match.when("exited", () => "done" as const),
    Match.whenOr("capped", "unchecked", () => "blocked" as const),
    // A complete Round waits on the Daemon's check: the Loop is not done until it exits.
    Match.when("running", () => (rolled === "done" ? ("working" as const) : rolled)),
    Match.when("ended", () => rolled),
    Match.exhaustive
  );

const parentState = (
  children: ReadonlyArray<TaskProjection>,
  blocked: boolean
): TaskProjection["state"] => {
  const live = children.filter((child) => child.state !== "canceled");

  if (live.some((child) => ["working", "review", "blocked"].includes(child.state)))
    return "working";

  if (blocked) return "waiting";

  if (live.every((child) => child.state === "done")) return "done";

  if (live.some((child) => child.state === "ready")) return "ready";

  return "waiting";
};

export interface ProjectionObservations {
  readonly offlineHosts?: ReadonlySet<Attempt["hostId"]>;
  readonly fetchedAttempts?: ReadonlySet<Attempt["id"]>;
}

/** Dependency acceptance and the latest Attempt determine Task state; Host staleness never settles it. */
export const projectTask = (
  record: ConstellationRecord,
  task: Task,
  observations: ProjectionObservations = {}
): TaskProjection => {
  const attempt = latestAttempt(record.graph, task.id);

  const blockedBy = [
    ...new Set([
      ...effectiveDeps(record.graph.tasks, task.id),
      ...(attempt?.state === "blocked" ? attempt.blockedOn : []),
    ]),
  ].filter((id) => !accepted(record.graph, id));

  const available = blockedBy.length === 0 ? "ready" : "waiting";

  const children = childTasks(record.graph.tasks, task.id);
  const container = children.some((child) => !child.canceled);

  const loop = container ? loopOf(record.graph, task.id) : undefined;

  const rolled = () =>
    parentState(
      children.map((child) => projectTask(record, child, observations)),
      blockedBy.length > 0
    );

  const state = task.canceled
    ? "canceled"
    : container
      ? loop === undefined
        ? rolled()
        : loopState(loop.status, rolled())
      : attempt === undefined || staleRound(record.graph, task, attempt)
        ? available
        : Match.value(attempt.state).pipe(
            Match.when("accepted", () => "done" as const),
            Match.when("rejected", () => available),
            Match.when("working", () => "working" as const),
            Match.when("blocked", () => "blocked" as const),
            Match.when("review", () => "review" as const),
            Match.when("lost", () => "lost" as const),
            Match.when("failed", () => "failed" as const),
            Match.exhaustive
          );

  return new TaskProjection({
    taskId: task.id,
    state,
    latestAttemptId: attempt?.id ?? null,
    blockedBy,
    children: children.map((child) => child.id),
    gatePromoted: record.promoted.has(task.id),
    liveness: null,
    stale:
      attempt !== undefined &&
      (record.stale.has(attempt.id) || observations.offlineHosts?.has(attempt.hostId) === true),
    branchFetched:
      attempt === undefined ||
      attempt.hostId === record.graph.hostId ||
      observations.fetchedAttempts?.has(attempt.id) === true,
  });
};

export const projectTasks = (record: ConstellationRecord, observations?: ProjectionObservations) =>
  record.graph.tasks.map((task) => projectTask(record, task, observations));

/** Runtime-only enrichment; pure graph decisions leave observational liveness unknown. */
export const enrichProjections = (
  record: ConstellationRecord,
  facts: ReadonlyMap<AttemptId, WorkerLiveness>,
  observations?: ProjectionObservations
) =>
  projectTasks(record, observations).map(
    (p) =>
      new TaskProjection({
        taskId: p.taskId,
        state: p.state,
        latestAttemptId: p.latestAttemptId,
        blockedBy: p.blockedBy,
        children: p.children,
        gatePromoted: p.gatePromoted,
        stale: p.stale,
        branchFetched: p.branchFetched,
        liveness: p.latestAttemptId === null ? null : (facts.get(p.latestAttemptId) ?? null),
      })
  );

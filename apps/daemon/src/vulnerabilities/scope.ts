/** Checkout books and the shared history of a paired review or Loop (ADR 0129). */
import type {
  Constellation,
  SessionId,
  Sweep,
  TaskId,
  WorkspaceId,
  WorktreeId,
} from "@polaris/protocol";
import { enclosingLoop, descendants } from "../constellation/loop/model.ts";
import { activeAttempt } from "../constellation/projections.ts";
import { pairOf } from "../constellation/sweeps/declare.ts";
import { pairingVisibility, reviewRunning } from "../constellation/sweeps/visibility.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import type { ReadModel } from "../store/model.ts";
import type { VulnerabilityBook } from "../store/vulnerabilities.ts";

const belongsTo = (graph: Constellation, tasks: ReadonlySet<TaskId>) => (sweep: Sweep) => {
  if (sweep.pairing != null)
    return sweep.pairing.constellationId === graph.id && tasks.has(sweep.pairing.worker);

  return graph.attempts.some(
    (attempt) =>
      tasks.has(attempt.taskId) &&
      attempt.sessionId === sweep.sessionId &&
      attempt.startedAt <= sweep.startedAt &&
      (attempt.endedAt == null || sweep.startedAt <= attempt.endedAt)
  );
};

export const inLoop = (graph: Constellation, loop: TaskId) =>
  belongsTo(graph, new Set(descendants(graph.tasks, loop).map((task) => task.id)));

/** A worker's unpaired Sweep can count after its Attempt ends, without publishing it to siblings. */
export const countsInLoop = (
  graph: Constellation,
  loop: TaskId,
  workspacePath: string | undefined
) => {
  const tasks = new Set(descendants(graph.tasks, loop).map((task) => task.id));
  const paired = belongsTo(graph, tasks);
  const workers = graph.attempts.filter((attempt) => tasks.has(attempt.taskId));

  return (sweep: Sweep) => {
    if (sweep.pairing != null) return paired(sweep);

    return workers.some(
      (attempt) =>
        attempt.sessionId === sweep.sessionId &&
        attempt.startedAt <= sweep.startedAt &&
        sweep.worktreeId ===
          (attempt.worktree === workspacePath ? undefined : worktreeIdFor(attempt.worktree))
    );
  };
};

export const workerContext = (model: ReadModel, workspaceId: WorkspaceId, sessionId: SessionId) => {
  for (const { graph } of model.constellations.values()) {
    if (graph.workspaceId !== workspaceId) continue;
    const attempt = graph.attempts.find((a) => a.sessionId === sessionId && activeAttempt(a));

    if (attempt !== undefined) return { graph, attempt };
  }

  return undefined;
};

/** Label and file Sweeps by the Attempt's checkout, even when the Attempt has ended. */
export const checkoutWorker = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  sessionId: SessionId
) => {
  const session = model.sessions.get(sessionId)?.session;

  if (session?.workspaceId !== workspaceId) return undefined;
  const active = workerContext(model, workspaceId, sessionId);

  if (active?.attempt.worktree === session.cwd) return active;

  return [...model.constellations.values()]
    .filter(({ graph }) => graph.workspaceId === workspaceId)
    .flatMap(({ graph }) => {
      const attempt = graph.attempts.findLast(
        (a) => a.sessionId === sessionId && a.worktree === session.cwd
      );

      return attempt === undefined ? [] : [{ graph, attempt }];
    })
    .sort((a, b) => b.attempt.startedAt.localeCompare(a.attempt.startedAt))[0];
};

const activeSweeps = (context: ReturnType<typeof workerContext>) => {
  if (context === undefined) return undefined;
  const { graph, attempt } = context;
  const loop = enclosingLoop(graph.tasks, attempt.taskId);

  if (loop !== undefined) return inLoop(graph, loop.id);
  const pair = pairOf(graph.tasks.find((task) => task.id === attempt.taskId));

  if (pair === null) return undefined;

  return (sweep: Sweep) =>
    sweep.pairing?.constellationId === graph.id && sweep.pairing.taskId === pair.of;
};

/** An accepted pair keeps published history in its Worktree before the next dispatch. */
const acceptedHistory = (model: ReadModel, workspaceId: WorkspaceId, sessionId: SessionId) => {
  const session = model.sessions.get(sessionId)?.session;

  if (session?.workspaceId !== workspaceId) return undefined;
  const history = new Map<Constellation["id"], Map<TaskId, boolean>>();

  for (const record of model.constellations.values()) {
    if (record.graph.workspaceId !== workspaceId) continue;

    const acceptedHere = record.graph.attempts.filter(
      (attempt) =>
        attempt.state === "accepted" &&
        attempt.sessionId === sessionId &&
        attempt.worktree === session.cwd
    );

    if (acceptedHere.length === 0) continue;
    const tasks = new Map(record.graph.tasks.map((task) => [task.id, task]));

    const reviews = new Map(
      acceptedHere.flatMap((attempt) => {
        const pair = pairOf(tasks.get(attempt.taskId));

        return pair === null ? [] : [[pair.of, !reviewRunning(record, pair.of)]];
      })
    );

    if (reviews.size > 0) history.set(record.graph.id, reviews);
  }

  if (history.size === 0) return undefined;
  const { publishedSweep } = pairingVisibility(model.constellations, sessionId);

  return (sweep: Sweep) => {
    if (sweep.pairing == null) return false;
    const settled = history.get(sweep.pairing.constellationId)?.get(sweep.pairing.taskId);

    return settled === true || (settled === false && publishedSweep(sweep));
  };
};

export const relatedSweeps = (model: ReadModel, workspaceId: WorkspaceId, sessionId: SessionId) => {
  const active = workerContext(model, workspaceId, sessionId);

  return active === undefined
    ? acceptedHistory(model, workspaceId, sessionId)
    : activeSweeps(active);
};

/** The Workspace directory has no Worktree id in the Vulnerability book. */
export const sessionWorktree = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  sessionId: SessionId
) => {
  const session = model.sessions.get(sessionId)?.session;

  if (session?.workspaceId !== workspaceId) return undefined;
  const workspace = model.workspaces.get(workspaceId);

  if (session.cwd === workspace?.path) return undefined;

  const worker = checkoutWorker(model, workspaceId, sessionId);

  return (
    session.worktreeId ??
    (worker === undefined ? undefined : worktreeIdFor(worker.attempt.worktree))
  );
};

/** The lead branch can live in its own Worktree, not the Lead's session directory. */
export const leadWorktree = (model: ReadModel, graph: Constellation) => {
  const { workspaceId, leadSessionId, leadBranch, leadCheckout } = graph;

  const holder =
    leadBranch === undefined
      ? undefined
      : [...model.worktrees.values()].find(
          (worktree) => worktree.workspaceId === workspaceId && worktree.branch === leadBranch
        );

  const path = holder?.path ?? leadCheckout;

  if (path === undefined) return sessionWorktree(model, workspaceId, leadSessionId);

  if (path === model.workspaces.get(workspaceId)?.path) return undefined;

  return holder?.id ?? worktreeIdFor(path);
};

const selectSweeps = (
  book: VulnerabilityBook,
  include: (sweep: Sweep) => boolean,
  root: boolean
) => {
  const sweeps = new Map([...book.sweeps].filter(([, sweep]) => include(sweep)));

  const vulnerabilities = new Map(
    [...book.vulnerabilities].filter(
      ([, v]) =>
        (v.credits.length === 0 && root) || v.credits.some((credit) => sweeps.has(credit.sweepId))
    )
  );

  return { sweeps, vulnerabilities };
};

/** Keep global V-/S- ids, but never match or mutate records outside this checkout and its review. */
export const checkoutBook = (
  book: VulnerabilityBook,
  worktreeId: WorktreeId | undefined,
  related?: (sweep: Sweep) => boolean
): VulnerabilityBook =>
  selectSweeps(
    book,
    (sweep) => sweep.worktreeId === worktreeId || related?.(sweep) === true,
    worktreeId === undefined
  );

/** Other paired reviews do not count, including legacy Sweeps filed under the Workspace root. */
export const loopBook = (
  book: VulnerabilityBook,
  worktreeId: WorktreeId | undefined,
  related: (sweep: Sweep) => boolean
) =>
  selectSweeps(
    book,
    (sweep) => related(sweep) || (sweep.pairing == null && sweep.worktreeId === worktreeId),
    worktreeId === undefined
  );

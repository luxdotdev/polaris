/** Checkout books and the shared history of a paired review or Loop (ADR 0129). */
import { isAbsolute, relative, sep } from "node:path";
import {
  type Attempt,
  type Constellation,
  NotFound,
  type SessionId,
  type Sweep,
  type TaskId,
  VulnerabilityRefused,
  type WorkspaceId,
  type Worktree,
  type WorktreeId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { enclosingLoop, descendants, loopOf } from "../constellation/loop/model.ts";
import { activeAttempt } from "../constellation/projections.ts";
import { pairOf } from "../constellation/sweeps/declare.ts";
import { pairingVisibility, reviewRunning } from "../constellation/sweeps/visibility.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import type { ReadModel } from "../store/model.ts";
import type { SweepCheckout, VulnerabilityBook } from "../store/vulnerabilities.ts";
import {
  lacksAdmin,
  lacksTree,
  observeWorktreeIdentity,
  sameWorktree,
} from "./checkoutIdentity.ts";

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

const removalsOf = (model: ReadModel, workspaceId: WorkspaceId, worktreeId: WorktreeId) =>
  model.worktreeGenerations?.get(workspaceId)?.get(worktreeId) ?? [];

const attemptCheckout = (model: ReadModel, workspaceId: WorkspaceId, attempt: Attempt) =>
  attempt.worktree === model.workspaces.get(workspaceId)?.path
    ? undefined
    : (worktreeContaining(model, workspaceId, attempt.worktree)?.id ??
      worktreeIdFor(attempt.worktree));

/** Match an older Sweep against the checkout generation as it was at dispatch. */
const generationCovered = (
  model: ReadModel,
  scope: SweepCheckout,
  workspaceId: WorkspaceId,
  at: string
) => {
  if (scope.worktreeId === undefined) return true;

  if (scope.checkoutGeneration === undefined) return false;
  const removals = removalsOf(model, workspaceId, scope.worktreeId);

  return (
    (removals.findLast(({ removedAt }) => removedAt < at)?.sequence ?? 0) ===
    scope.checkoutGeneration
  );
};

/** A worker's unpaired Sweep can count after its Attempt ends or its Worktree is removed. */
export const countsInLoop = (model: ReadModel, graph: Constellation, loop: TaskId) => {
  const paired = inLoop(graph, loop);

  const workers = graph.attempts.flatMap((attempt) =>
    attempt.dispatchedInLoop?.taskId === loop
      ? [{ attempt, id: attemptCheckout(model, graph.workspaceId, attempt) }]
      : []
  );

  return (sweep: Sweep) => {
    if (sweep.pairing != null) return paired(sweep);

    if (sweep.loopOrigin !== undefined)
      return sweep.loopOrigin?.constellationId === graph.id && sweep.loopOrigin.taskId === loop;

    return workers.some(
      ({ attempt, id }) =>
        sweep.sessionId === attempt.sessionId &&
        sweep.startedAt >= attempt.startedAt &&
        sweep.worktreeId === id &&
        generationCovered(model, sweep, graph.workspaceId, attempt.startedAt)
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
  const cwd = worktreeContaining(model, workspaceId, session.cwd)?.path ?? session.cwd;

  if (active?.attempt.worktree === cwd) return active;

  return [...model.constellations.values()]
    .filter(({ graph }) => graph.workspaceId === workspaceId)
    .flatMap(({ graph }) => {
      const attempt = graph.attempts.findLast(
        (a) => a.sessionId === sessionId && a.worktree === cwd
      );

      return attempt === undefined ? [] : [{ graph, attempt }];
    })
    .sort((a, b) => b.attempt.startedAt.localeCompare(a.attempt.startedAt))[0];
};

const attemptUsesCheckout = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  checkout: CheckoutScope,
  startedAt: string
) =>
  generationCovered(model, checkout, workspaceId, startedAt) &&
  (checkout.checkoutCreatedAtMs === undefined ||
    checkout.checkoutCreatedAtMs <= Date.parse(startedAt));

/** Unpaired Sweeps stamp the Attempt's Loop and Round before leaving the commit lock. */
export const loopOriginOf = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  sessionId: SessionId | null,
  checkout: CheckoutScope
): Sweep["loopOrigin"] => {
  if (sessionId === null) return null;
  const worker = checkoutWorker(model, workspaceId, sessionId);

  if (worker === undefined) return null;
  const { attempt, graph } = worker;
  const membership = attempt.dispatchedInLoop;

  // Whatever the generation: a worker resumed after its Worktree was removed still counts (V-106).
  if (membership == null || checkout.worktreeId !== attemptCheckout(model, workspaceId, attempt))
    return null;

  return {
    constellationId: graph.id,
    taskId: membership.taskId,
    round: loopOf(graph, membership.taskId)?.round ?? membership.round,
  };
};

/**
 * `loopOriginOf`, refused for a Loop's worker outside its Attempt's checkout: its Sweep would
 * carry no Loop and the Loop's count would miss what it finds (V-106).
 */
export const loopStamp = Effect.fnUntraced(function* (
  model: ReadModel,
  workspaceId: WorkspaceId,
  sessionId: SessionId,
  checkout: CheckoutScope
) {
  const origin = loopOriginOf(model, workspaceId, sessionId, checkout);
  const worker = workerContext(model, workspaceId, sessionId);

  // The Lead carries a Gate from its own checkout: that Attempt is no Loop worker's.
  if (
    origin !== null ||
    worker?.attempt.dispatchedInLoop == null ||
    worker.graph.leadSessionId === sessionId
  )
    return origin;

  return yield* new VulnerabilityRefused({
    code: "E-CHECKOUT-UNSUPPORTED",
    message:
      "This session works a Loop's Task, but not in its Attempt's checkout, so the Loop would not count this Sweep",
    fix: "No Sweep was started. Tell the Lead with ask; it can dispatch the Task again in a fresh Worktree.",
  });
});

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
const acceptedHistory = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  sessionId: SessionId,
  checkout: CheckoutScope
) => {
  const session = model.sessions.get(sessionId)?.session;

  if (session?.workspaceId !== workspaceId) return undefined;
  const cwd = worktreeContaining(model, workspaceId, session.cwd)?.path ?? session.cwd;
  const history = new Map<Constellation["id"], Map<TaskId, boolean>>();

  for (const record of model.constellations.values()) {
    if (record.graph.workspaceId !== workspaceId) continue;

    const acceptedHere = record.graph.attempts.filter(
      (attempt) =>
        attempt.state === "accepted" &&
        attempt.sessionId === sessionId &&
        attempt.worktree === cwd &&
        attemptUsesCheckout(model, workspaceId, checkout, attempt.startedAt)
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

export const relatedSweeps = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  sessionId: SessionId,
  checkout: CheckoutScope
) => {
  const active = workerContext(model, workspaceId, sessionId);

  return active === undefined
    ? acceptedHistory(model, workspaceId, sessionId, checkout)
    : activeSweeps(active);
};

const contains = (path: string, cwd: string) => {
  const from = relative(path, cwd);

  return !isAbsolute(from) && from !== ".." && !from.startsWith(`..${sep}`);
};

const worktreeContaining = (model: ReadModel, workspaceId: WorkspaceId, cwd: string) => {
  let closest: Worktree | undefined;

  for (const worktree of model.worktrees.values()) {
    if (
      worktree.workspaceId !== workspaceId ||
      worktree.path === model.workspaces.get(workspaceId)?.path ||
      !contains(worktree.path, cwd)
    )
      continue;

    if (closest === undefined || worktree.path.length > closest.path.length) closest = worktree;
  }

  return closest;
};

/** The Workspace directory has no Worktree id in the Vulnerability book. */
const sessionWorktree = (model: ReadModel, workspaceId: WorkspaceId, sessionId: SessionId) => {
  const session = model.sessions.get(sessionId)?.session;

  if (session?.workspaceId !== workspaceId) return undefined;
  const workspace = model.workspaces.get(workspaceId);

  if (session.cwd === workspace?.path) return undefined;

  const id = session.worktreeId;

  if (id !== null && model.worktrees.get(id)?.workspaceId === workspaceId) return id;
  const detected = worktreeContaining(model, workspaceId, session.cwd);

  if (detected !== undefined) return detected.id;

  if (id !== null) return id;

  const path = checkoutWorker(model, workspaceId, sessionId)?.attempt.worktree;

  return path === undefined ? undefined : worktreeIdFor(path);
};

const unsupportedCheckout = (message: string) =>
  new VulnerabilityRefused({
    code: "E-CHECKOUT-UNSUPPORTED",
    message,
    fix: "Use these tools from an Agent Session in the Workspace directory or a Worktree.",
  });

/** An Agent Session may use the root book only when it works in the Workspace directory. */
export const sessionCheckout = Effect.fnUntraced(function* (
  model: ReadModel,
  workspaceId: WorkspaceId,
  sessionId: SessionId
) {
  const session = model.sessions.get(sessionId)?.session;

  if (session?.workspaceId !== workspaceId)
    return yield* new NotFound({ what: "Agent session", id: sessionId });

  if (
    [...model.reviewCheckouts.values()].some(
      (checkout) => checkout.workspaceId === workspaceId && contains(checkout.path, session.cwd)
    )
  )
    return yield* unsupportedCheckout("Vulnerability tools are not supported in Review Checkouts");

  const worktreeId = sessionWorktree(model, workspaceId, sessionId);

  if (worktreeId === undefined && session.cwd !== model.workspaces.get(workspaceId)?.path)
    return yield* unsupportedCheckout("This Agent Session's checkout could not be identified");

  return checkoutOf(model, workspaceId, worktreeId, session.cwd);
});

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

  return holder?.id ?? worktreeContaining(model, workspaceId, path)?.id ?? worktreeIdFor(path);
};

export interface CheckoutScope extends SweepCheckout {
  readonly checkoutCreatedAtMs?: number | undefined;
  readonly checkoutEarlierIdentity?: string | undefined;
}

export const checkoutOf = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  worktreeId: WorktreeId | undefined,
  fallbackPath?: string
): CheckoutScope => {
  if (worktreeId === undefined) return {};
  const worktree = model.worktrees.get(worktreeId);
  const path = worktree?.workspaceId === workspaceId ? worktree.path : fallbackPath;
  const marker = path === undefined ? undefined : observeWorktreeIdentity(path);

  const checkout: CheckoutScope = {
    worktreeId,
    checkoutGeneration: removalsOf(model, workspaceId, worktreeId).at(-1)?.sequence ?? 0,
  };

  return marker === undefined
    ? checkout
    : {
        ...checkout,
        checkoutIdentity: marker.identity,
        checkoutEarlierIdentity: marker.earlierIdentity,
        checkoutCreatedAtMs: marker.createdAtMs,
      };
};

export const sameGeneration = (a: SweepCheckout, b: SweepCheckout) =>
  a.worktreeId === b.worktreeId && a.checkoutGeneration === b.checkoutGeneration;

export const sameCheckout = (a: SweepCheckout, b: SweepCheckout) =>
  sameGeneration(a, b) && a.checkoutIdentity === b.checkoutIdentity;

/** Whether a stamp names the Worktree at `scope`, whatever git calls its directory now. */
export const stampedHere = (stamp: SweepCheckout, scope: CheckoutScope) =>
  sameGeneration(stamp, scope) &&
  (stamp.checkoutIdentity === undefined || scope.checkoutIdentity === undefined
    ? stamp.checkoutIdentity === scope.checkoutIdentity
    : sameWorktree(stamp.checkoutIdentity, scope.checkoutIdentity));

/**
 * An older Sweep, whose stamp names no working tree directory, remains if it carries this
 * checkout's own earlier identity or this checkout predates its start.
 */
const olderSweepHere = ({ checkoutIdentity, startedAt }: Sweep, scope: CheckoutScope) => {
  if (checkoutIdentity !== undefined && !lacksTree(checkoutIdentity)) return false;

  return (
    (checkoutIdentity === undefined
      ? scope.checkoutIdentity !== undefined && lacksAdmin(scope.checkoutIdentity)
      : checkoutIdentity === scope.checkoutEarlierIdentity) ||
    (scope.checkoutCreatedAtMs !== undefined && scope.checkoutCreatedAtMs < Date.parse(startedAt))
  );
};

export const sweepInCheckout = (sweep: Sweep, scope: CheckoutScope) =>
  stampedHere(sweep, scope) || (sameGeneration(sweep, scope) && olderSweepHere(sweep, scope));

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
  scope: CheckoutScope,
  related?: (sweep: Sweep) => boolean
): VulnerabilityBook =>
  selectSweeps(
    book,
    (sweep) => sweepInCheckout(sweep, scope) || related?.(sweep) === true,
    scope.worktreeId === undefined
  );

/** Other paired reviews do not count, including legacy Sweeps filed under the Workspace root. */
export const loopBook = (
  book: VulnerabilityBook,
  scope: CheckoutScope,
  related: (sweep: Sweep) => boolean
) =>
  selectSweeps(
    book,
    (sweep) =>
      related(sweep) ||
      (sweep.pairing == null && sweep.loopOrigin == null && sweepInCheckout(sweep, scope)),
    scope.worktreeId === undefined
  );

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type {
  Constellation,
  ConstellationTransferError,
  HostId,
  SessionId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { snapshotOf, stateOf } from "../../engine/session.ts";
import type { ReadModel, SessionRecord } from "../../store/model.ts";
import { ACTIVE_STATES, insideDirectory } from "../../store/commitFences.ts";
import type { TransferStorage } from "../transfers/storage.ts";

/** Who else is in a worktree right now, read from one model: a reason to keep it, or null. */
export interface Occupancy {
  readonly hostId: HostId;
  readonly occupied: (worktree: string) => string | null;
}

/** How a cleanup learns who is in a worktree, and keeps others out while it removes one. */
export interface OccupancySource {
  /** The model afresh at each use; a path that was missing earlier in the run stays so (V-7). */
  readonly read: Effect.Effect<Occupancy, ConstellationTransferError>;
  /** As `read`, looking again for every missing path: the last word before a removal. */
  readonly readLast: Effect.Effect<Occupancy, ConstellationTransferError>;
  /** Runs `removal` while nothing can start in `worktree` (V-6), with a `readLast` in it. */
  readonly whileRemoving: <A, E, R>(
    worktree: string,
    removal: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | ConstellationTransferError, R>;
}

const LIVE_ATTEMPT: ReadonlySet<string> = new Set(["working", "blocked", "review"]);

/**
 * Resolves paths for one cleanup run (V-7). An existing path is looked up once; a missing one once
 * until `lookAgain`, which the last read before a removal calls, since a session may have made it.
 */
export const pathResolver = () => {
  const existing = new Map<string, string>();
  const missing = new Map<string, string>();

  return {
    real: (path: string) => {
      const cached = existing.get(path) ?? missing.get(path);

      if (cached !== undefined) return cached;

      try {
        const real = realpathSync.native(path);
        existing.set(path, real);

        return real;
      } catch {
        const absolute = resolve(path);
        missing.set(path, absolute);

        return absolute;
      }
    },
    lookAgain: () => missing.clear(),
  };
};

/** This Host's mirrors of other owners' graphs (V-8), found through the sessions they assign. */
export const mirrorsIn = Effect.fnUntraced(function* (
  model: ReadModel,
  storage: Pick<TransferStorage["Service"], "assignmentsForSession">
) {
  const graphs: Array<Constellation> = [];

  for (const id of model.sessions.keys())
    for (const { graph } of yield* storage.assignmentsForSession(id)) graphs.push(graph);

  return graphs;
});

/** One graph per owner Host and Constellation, at its latest revision: no owner replaces another's. */
const latest = (graphs: ReadonlyArray<Constellation>) => {
  const byOwner = new Map<string, Constellation>();

  for (const graph of graphs) {
    const key = JSON.stringify([graph.hostId, graph.id]);
    const seen = byOwner.get(key);

    if (seen === undefined || seen.revision < graph.revision) byOwner.set(key, graph);
  }

  return [...byOwner.values()];
};

const hasBackgroundWork = (record: SessionRecord | undefined) =>
  record !== undefined &&
  stateOf(snapshotOf(record)) === "idle" &&
  (record.session.backgroundTasks.length > 0 || record.session.backgroundReportsPending);

/**
 * Occupancy across every Constellation and Agent Session on this Host, by worktree path: a live
 * Attempt in any graph, a running Turn in a session placed there, or another session working in it.
 */
export const occupancyOf = (
  model: ReadModel,
  hostId: HostId,
  graph: Constellation,
  mirrors: ReadonlyArray<Constellation> = [],
  real: (path: string) => string = pathResolver().real
): Occupancy => {
  const sessionState = (id: SessionId) => stateOf(snapshotOf(model.sessions.get(id)));

  // A worker Host's model lacks the owners' graphs: its mirrors and the one being cleaned count.
  const graphs = latest([
    graph,
    ...[...model.constellations.values()].map((r) => r.graph),
    ...mirrors,
  ]);

  // An ended Attempt matters only for its session, so not once that is archived or gone.
  const attempts = graphs.flatMap((g) =>
    g.attempts
      .filter(
        (a) =>
          a.hostId === hostId &&
          (LIVE_ATTEMPT.has(a.state) || !["archived", "new"].includes(sessionState(a.sessionId)))
      )
      .map((attempt) => ({ graph: g, attempt, path: real(attempt.worktree) }))
  );

  const sessions = [...model.sessions.values()].flatMap((record) =>
    stateOf(snapshotOf(record)) === "archived"
      ? []
      : [{ id: record.session.id, cwd: real(record.session.cwd) }]
  );

  return {
    hostId,
    occupied: (worktree) => {
      const root = real(worktree);
      const here = attempts.filter((a) => a.path === root);
      const live = here.find((a) => LIVE_ATTEMPT.has(a.attempt.state));

      if (live !== undefined)
        // The reason is kept as text and read by any Lead: an id, never another author's name.
        return `Attempt ${live.attempt.taskId}${live.graph.id === graph.id ? "" : ` of Constellation ${live.graph.id}`} is still live in the worktree`;

      if (here.some((a) => ACTIVE_STATES.has(sessionState(a.attempt.sessionId))))
        return "Its worker session has a running Turn";

      // Its Harness can start a Turn by itself when that work reports back.
      if (here.some((a) => hasBackgroundWork(model.sessions.get(a.attempt.sessionId))))
        return "Its worker session has background work";

      const workers = new Set(here.map((a) => a.attempt.sessionId));

      const other = sessions.find((s) => !workers.has(s.id) && insideDirectory(s.cwd, root));

      return other === undefined ? null : `Session ${other.id} works in the worktree`;
    },
  };
};

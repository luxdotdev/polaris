import { dirname } from "node:path";
import type {
  Constellation,
  ConstellationTransferError,
  HostId,
  SessionId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { snapshotOf, stateOf } from "../../engine/session.ts";
import type { ReadModel, SessionRecord } from "../../store/model.ts";
import { ACTIVE_STATES } from "../../store/commitFences.ts";
import type { TransferStorage } from "../transfers/storage.ts";
import { pathResolver } from "./paths.ts";

/** Who else is in a worktree right now, read from one model: a reason to keep it, or null. */
export interface Occupancy {
  readonly hostId: HostId;
  readonly occupied: (worktree: string) => string | null;
}

/** How a cleanup learns who is in a worktree, and keeps others out while it removes one. */
export interface OccupancySource {
  /** The model afresh at each use; a path that was missing earlier in the run stays so (V-7). */
  readonly read: Effect.Effect<Occupancy, ConstellationTransferError>;
  /** As `read`, seeing every missing path that has appeared: the last word before a removal. */
  readonly readLast: Effect.Effect<Occupancy, ConstellationTransferError>;
  /** Runs `removal` while nothing can start in `worktree` (V-6), with a `readLast` in it. */
  readonly whileRemoving: <A, E, R>(
    worktree: string,
    removal: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | ConstellationTransferError, R>;
}

const LIVE_ATTEMPT: ReadonlySet<string> = new Set(["working", "blocked", "review"]);

type AssignmentIndex = Pick<
  TransferStorage["Service"],
  "assignmentsForSession" | "hasAssignmentsForSession"
>;

/** This Host's mirrors of other owners' graphs (V-8), found through the sessions they assign. */
const mirrorsIn = Effect.fnUntraced(function* (model: ReadModel, storage: AssignmentIndex) {
  const graphs: Array<Constellation> = [];

  for (const id of model.sessions.keys())
    if (storage.hasAssignmentsForSession?.(id) !== false)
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

/** The sessions at or under each directory, in the model's order. */
const sessionsUnder = (sessions: Iterable<{ readonly id: SessionId; readonly cwd: string }>) => {
  const under = new Map<string, Array<SessionId>>();

  for (const { id, cwd } of sessions)
    for (let dir = cwd, below = ""; dir !== below; below = dir, dir = dirname(dir)) {
      const ids = under.get(dir);

      if (ids === undefined) under.set(dir, [id]);
      else ids.push(id);
    }

  return under;
};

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
      .map((attempt) => ({ graph: g, attempt }))
  );

  const attemptsAt = Map.groupBy(attempts, (a) => real(a.attempt.worktree));

  const sessionsIn = sessionsUnder(
    [...model.sessions.values()].flatMap(({ session }) =>
      session.state === "archived" ? [] : [{ id: session.id, cwd: real(session.cwd) }]
    )
  );

  return {
    hostId,
    occupied: (worktree) => {
      const root = real(worktree);
      const here = attemptsAt.get(root) ?? [];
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

      const other = sessionsIn.get(root)?.find((id) => !workers.has(id));

      return other === undefined ? null : `Session ${other} works in the worktree`;
    },
  };
};

const sameItems = <A>(a: ReadonlyArray<A>, b: ReadonlyArray<A>) =>
  a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * One run's reads of who is in a worktree. Each reads the model afresh, and indexes it again only
 * when its sessions, graphs or mirrors changed or a missing path appeared (V-7).
 */
export const occupancyReads = (input: {
  readonly model: Effect.Effect<ReadModel>;
  readonly storage: AssignmentIndex;
  readonly hostId: HostId;
  readonly graph: Constellation;
}): Pick<OccupancySource, "read" | "readLast"> => {
  const paths = pathResolver();

  let last:
    | {
        readonly model: ReadModel;
        readonly mirrors: ReadonlyArray<Constellation>;
        readonly appeared: number;
        readonly occupancy: Occupancy;
      }
    | undefined;

  const read = Effect.gen(function* () {
    const model = yield* input.model;
    const mirrors = yield* mirrorsIn(model, input.storage);
    const appeared = paths.appeared();

    if (
      last === undefined ||
      last.model.sessions !== model.sessions ||
      last.model.constellations !== model.constellations ||
      last.appeared !== appeared ||
      !sameItems(last.mirrors, mirrors)
    ) {
      const occupancy = occupancyOf(model, input.hostId, input.graph, mirrors, paths.real);
      last = { model, mirrors, appeared, occupancy };
    }

    return last.occupancy;
  });

  return {
    read,
    // Read again after the look, which takes time: an Attempt may start meanwhile.
    readLast: read.pipe(Effect.andThen(Effect.promise(paths.lookAgain)), Effect.andThen(read)),
  };
};

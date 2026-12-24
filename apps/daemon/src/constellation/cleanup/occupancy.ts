import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { Constellation, HostId, SessionId, SessionState } from "@polaris/protocol";
import { snapshotOf, stateOf } from "../../engine/session.ts";
import type { ReadModel } from "../../store/model.ts";

/** Who else is in a worktree right now, read from one model: a reason to keep it, or null. */
export interface Occupancy {
  readonly hostId: HostId;
  readonly occupied: (worktree: string) => string | null;
}

/** Session States in which a Turn is running, about to, or a terminal holds the session. */
const ACTIVE: ReadonlySet<SessionState | "new"> = new Set([
  "starting",
  "working",
  "needs-you",
  "in-terminal",
]);

const LIVE_ATTEMPT: ReadonlySet<string> = new Set(["working", "blocked", "review"]);

const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

const inside = (path: string, root: string) => path === root || path.startsWith(`${root}${sep}`);

/**
 * Occupancy across every Constellation and Agent Session on this Host, by worktree path: a live
 * Attempt in any graph, a running Turn in a session placed there, or another session working in it.
 */
export const occupancyOf = (model: ReadModel, hostId: HostId, graph: Constellation): Occupancy => {
  const sessionState = (id: SessionId) => stateOf(snapshotOf(model.sessions.get(id)));

  // A worker Host's model lacks the owner's graph: the one being cleaned always counts.
  const graphs = [
    graph,
    ...[...model.constellations.values()].flatMap((r) =>
      r.graph.id === graph.id ? [] : [r.graph]
    ),
  ];

  const attempts = graphs.flatMap((g) =>
    g.attempts.map((attempt) => ({ graph: g, attempt, path: real(attempt.worktree) }))
  );

  const sessions = [...model.sessions.values()].map((record) => ({
    id: record.session.id,
    state: stateOf(snapshotOf(record)),
    cwd: real(record.session.cwd),
  }));

  return {
    hostId,
    occupied: (worktree) => {
      const root = real(worktree);
      const here = attempts.filter((a) => a.path === root);
      const live = here.find((a) => LIVE_ATTEMPT.has(a.attempt.state));

      if (live !== undefined)
        // The reason is kept as text and read by any Lead: an id, never another author's name.
        return `Attempt ${live.attempt.taskId}${live.graph.id === graph.id ? "" : ` of Constellation ${live.graph.id}`} is still live in the worktree`;

      if (here.some((a) => ACTIVE.has(sessionState(a.attempt.sessionId))))
        return "Its worker session has a running Turn";

      const workers = new Set(here.map((a) => a.attempt.sessionId));

      const other = sessions.find(
        (s) => !workers.has(s.id) && s.state !== "archived" && inside(s.cwd, root)
      );

      return other === undefined ? null : `Session ${other.id} works in the worktree`;
    },
  };
};

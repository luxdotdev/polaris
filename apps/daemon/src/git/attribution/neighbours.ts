/**
 * The other Agent Sessions that worked in a checkout while a run of Turns did (ADR 0153), found in
 * the read model. Loaded with the Daemon: a session alone in its checkout costs only this.
 */
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { AgentSession, SessionId, Turn, Worktree, WorktreeId } from "@polaris/protocol";
import { isWithin, realPathOrNull } from "../../files/fs.ts";
import { dotGitsAbove } from "../git.ts";

/** The part of a `SessionRecord` this reads; `turns` are the latest ones only. */
export interface SessionTurns {
  readonly session: Pick<
    AgentSession,
    "id" | "title" | "cwd" | "turnCount" | "subagent" | "origin" | "worktreeId"
  >;
  readonly turns: ReadonlyArray<Turn>;
}

/** Epoch ms; `to` is Infinity while the last Turn's diff reads the working tree. */
export interface Window {
  readonly from: number;
  readonly to: number;
}

type TurnTimes = Pick<Turn, "startedAt" | "endedAt">;

export const windowOf = (first: TurnTimes, last: TurnTimes): Window => ({
  from: Date.parse(first.startedAt),
  to: last.endedAt === null ? Infinity : Date.parse(last.endedAt),
});

export const overlaps = (turn: TurnTimes, window: Window): boolean => {
  const own = windowOf(turn, turn);

  return own.from < window.to && own.to > window.from;
};

/** Whether a Turn older than the ones in memory could still reach into `window`. */
export const reachesBack = ({ session, turns }: SessionTurns, window: Window): boolean => {
  const oldest = turns[0];

  return (
    session.turnCount > turns.length &&
    (oldest === undefined || Date.parse(oldest.startedAt) > window.from)
  );
};

export type Sessions = ReadonlyMap<SessionId, SessionTurns>;

/** The session whose work `record` is: a Polaris Subagent's is its parent's, up to the viewer. */
export const ownerOf = (sessions: Sessions, record: SessionTurns, viewer: SessionId): SessionId => {
  let at = record;

  while (at.session.id !== viewer) {
    const parent = sessions.get(at.session.subagent?.parentSessionId ?? at.session.id);

    if (parent === undefined || parent === at) break;
    at = parent;
  }

  return at.session.id;
};

/** Where each Worktree is, for the sessions that work in one. */
export type WorktreePaths = ReadonlyMap<WorktreeId, Pick<Worktree, "path">>;

/** One works in a Worktree the other's directory is outside of: no file is in both checkouts. */
const apart = (worktrees: WorktreePaths, a: SessionTurns, b: SessionTurns): boolean => {
  const [mine, theirs] = [a.session.worktreeId, b.session.worktreeId];

  if (mine === theirs) return false;

  if (mine !== null && theirs !== null) return true;
  const worktree = worktrees.get((mine ?? theirs)!);
  const outside = mine === null ? a : b;

  return worktree !== undefined && !isWithin(worktree.path, outside.session.cwd);
};

/** `path` with its symlinks resolved, however much of it still exists. */
export const resolvedPath = (path: string): string => {
  const whole = realPathOrNull(path);
  const parent = dirname(path);

  if (whole !== null || parent === path) return whole ?? path;

  return join(resolvedPath(parent), basename(path));
};

/** The nearest folder of `path` that still exists: git can't start in one that's gone. */
export const existingFolder = (path: string): string => {
  const parent = dirname(path);

  return parent === path || existsSync(path) ? path : existingFolder(parent);
};

/** The `.git` that decides a directory's checkout; undefined outside any. */
const checkoutOf = (dir: string) => dotGitsAbove(dir).at(-1);

/**
 * The sessions whose Turns may overlap `window` in `viewer`'s checkout, by directory: its own, one
 * inside it or around it, or another folder of the same checkout. Its Polaris Subagents come too; a Reviewer's session writes nothing.
 */
export const neighbours = (
  sessions: Sessions,
  worktrees: WorktreePaths,
  viewer: SessionTurns,
  window: Window
): ReadonlyArray<SessionTurns> => {
  const { id, cwd } = viewer.session;
  let here: { readonly path: string; readonly checkout: string | undefined } | null = null;

  const near = (other: string) => {
    if (other === cwd) return true;

    if (here === null) {
      const path = resolvedPath(cwd);
      here = { path, checkout: checkoutOf(path) };
    }

    // A folder removed since still held a session's work.
    const there = resolvedPath(other);

    if (isWithin(here.path, there) || isWithin(there, here.path)) return true;

    return here.checkout !== undefined && here.checkout === checkoutOf(there);
  };

  return [...sessions.values()].filter(
    (record) =>
      record.session.id !== id &&
      record.session.origin == null &&
      (record.turns.some((turn) => overlaps(turn, window)) || reachesBack(record, window)) &&
      !apart(worktrees, viewer, record) &&
      near(record.session.cwd)
  );
};

/** Whether another session, not a Polaris Subagent of `viewer`'s, may have worked there meanwhile. */
export const sharedDuring = (
  sessions: Sessions,
  viewer: SessionId,
  nearby: ReadonlyArray<SessionTurns>
): boolean => nearby.some((record) => ownerOf(sessions, record, viewer) !== viewer);

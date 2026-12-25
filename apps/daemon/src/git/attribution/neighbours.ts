/**
 * The other Agent Sessions that worked in a checkout while a run of Turns did (ADR 0153), found in
 * the read model. Loaded with the Daemon: a session alone in its checkout costs only this.
 */
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import type {
  AgentSession,
  SessionId,
  Subagent,
  SubagentId,
  Turn,
  Worktree,
  WorktreeId,
} from "@polaris/protocol";
import { isWithin, realPathOrNull } from "../../files/fs.ts";
import { dotGitsAbove } from "../git.ts";

/** The part of a `SessionRecord` this reads; `turns` are the latest ones only. */
export interface SessionTurns {
  readonly session: Pick<
    AgentSession,
    "id" | "title" | "cwd" | "turnCount" | "subagent" | "origin" | "worktreeId"
  >;
  readonly turns: ReadonlyArray<Turn>;
  /** The Harness Subagents still working. */
  readonly subagents?: ReadonlyMap<SubagentId, Pick<Subagent, "turnId">>;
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

/** The folder a session's checkout is rooted at: its own directory outside any. */
export const checkoutRoot = (cwd: string): string => {
  const here = resolvedPath(cwd);
  const found = checkoutOf(here);
  const colon = found?.indexOf(":") ?? -1;

  // `kind:folder`, or a word when the environment decides it.
  return found === undefined || colon < 0 ? here : found.slice(colon + 1);
};

/** The ways a command may write `path`: with either slash on Windows. */
export const spellings = (path: string): ReadonlyArray<string> =>
  sep === "/" ? [path] : [path, path.replaceAll(sep, "/")];

const swapCase = (text: string) =>
  text.replace(/[a-z]/gi, (letter) =>
    letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase()
  );

const idOf = (path: string) => {
  const found = statSync(path, { bigint: true, throwIfNoEntry: false });

  return found === undefined ? null : `${found.dev}:${found.ino}`;
};

/** Whether the volume `path` is on takes its name in any case, as macOS's and Windows's usually do. */
export const foldsCase = (path: string): boolean => {
  if (process.platform === "win32") return true;
  const parent = dirname(path);

  if (parent === path) return false;
  const name = basename(path);
  const other = swapCase(name);

  if (other === name) return foldsCase(parent);
  const id = idOf(path);

  // One removed since was on the volume its folder is on.
  return id === null ? foldsCase(parent) : id === idOf(join(parent, other));
};

/**
 * Reads text that may name `root` as its volume does: every spelling of one path (`//`, `/./`,
 * another case where it takes any, an accent composed or not) comes out the same. A backslash
 * before a blank stays: in Windows' bash it escapes the blank, and the name goes on.
 */
export const spellingOn = (root: string) => {
  const folds = foldsCase(root);

  return (text: string): string => {
    const slashed = sep === "/" ? text : text.replace(/\\(?!\s)/g, "/");
    const one = slashed.normalize("NFC").replace(/\/(?:\.?\/)+/g, "/");

    return folds ? one.toLowerCase() : one;
  };
};

/** The highest folder of `cwd`, as it was given, that is in the checkout: its root, mostly. */
const givenRoot = (root: string, cwd: string): string => {
  let highest = cwd;

  for (let at = cwd; dirname(at) !== at; at = dirname(at))
    if (isWithin(root, resolvedPath(at))) highest = at;

  return highest;
};

/**
 * How a command may write the checkout of a session at `cwd`: its root, also through the symlink
 * `cwd` was given with, or `cwd` itself.
 */
export const rootNames = (root: string, cwd: string): ReadonlyArray<string> => {
  // A checkout's root is a real path, and the home folder may be a symlink to one.
  const homes = [...new Set([homedir(), resolvedPath(homedir())])];

  const names = [...new Set([root, givenRoot(root, cwd), cwd])].flatMap((path) => {
    const home = homes.find((folder) => path !== folder && isWithin(folder, path));

    return home === undefined
      ? [path]
      : [
          path,
          ...["~", "$HOME", "${HOME}", '"$HOME"', '"${HOME}"'].map((name) =>
            join(name, relative(home, path))
          ),
        ];
  });

  return names.flatMap(spellings);
};

/** Whether `record` is another session of the user's or an agent's with a Turn during `window`. */
const during = (record: SessionTurns, viewer: SessionTurns, window: Window): boolean =>
  record.session.id !== viewer.session.id &&
  record.session.origin == null &&
  (record.turns.some((turn) => overlaps(turn, window)) || reachesBack(record, window));

/** Whether `record` is such a session that had begun a Turn by the end of `window`, over or not. */
const begunBy = (record: SessionTurns, viewer: SessionTurns, window: Window): boolean =>
  record.session.id !== viewer.session.id &&
  record.session.origin == null &&
  (record.session.turnCount > record.turns.length ||
    record.turns.some(({ startedAt }) => Date.parse(startedAt) < window.to));

/** Tells whether a session works in `viewer`'s checkout, by directory. */
const nearTo = (worktrees: WorktreePaths, viewer: SessionTurns) => {
  const { cwd } = viewer.session;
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

  return (record: SessionTurns) => !apart(worktrees, viewer, record) && near(record.session.cwd);
};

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
  const near = nearTo(worktrees, viewer);

  return [...sessions.values()].filter((record) => during(record, viewer, window) && near(record));
};

/**
 * Every session with a Turn begun by the end of `window`, but `viewer`'s own work: those in its
 * checkout, as `neighbours` finds them, and those that started elsewhere.
 */
export const everyoneBy = (
  sessions: Sessions,
  worktrees: WorktreePaths,
  viewer: SessionTurns,
  window: Window
) => {
  const isNear = nearTo(worktrees, viewer);
  const near: Array<SessionTurns> = [];
  const far: Array<SessionTurns> = [];

  for (const record of sessions.values())
    if (
      begunBy(record, viewer, window) &&
      ownerOf(sessions, record, viewer.session.id) !== viewer.session.id
    )
      (isNear(record) ? near : far).push(record);

  return { near, far };
};

/** Whether another session, not a Polaris Subagent of `viewer`'s, may have worked there meanwhile. */
export const sharedDuring = (
  sessions: Sessions,
  viewer: SessionId,
  nearby: ReadonlyArray<SessionTurns>
): boolean => nearby.some((record) => ownerOf(sessions, record, viewer) !== viewer);

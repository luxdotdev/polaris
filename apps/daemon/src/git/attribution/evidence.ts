/**
 * What a session's items say it wrote (ADR 0153): its file tools' changes, and the files the tree
 * changed while its shell commands ran (ADR 0117), by path in the repository.
 */
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type ItemFileChange, type Turn, TurnItem } from "@polaris/protocol";
import { Match } from "effect";
import { isWithin } from "../../files/fs.ts";
import { isReadOnlyCommand } from "../../harness/readOnlyCommand.ts";
import { patchEdits } from "./edits.ts";
import { leavesRunning } from "./leavesRunning.ts";
import { resolvedPath, spellingOn, type Window } from "./neighbours.ts";
import type { Claim, Writer } from "./verdicts.ts";

export type PathOf = (path: string) => string | null;

/** `path` with the symlinks above it resolved, not its own: git names the link. */
const resolved = (path: string): string => join(resolvedPath(dirname(path)), basename(path));

/**
 * Reads an item's path (absolute, or relative to the session's `cwd`) as git names it under
 * `root`; null outside it. `changed` settles the case where the disk ignores it.
 */
export const pathsUnder = (root: string, cwd: string, changed: Iterable<string>): PathOf => {
  const paths = new Set(changed);
  const folded = new Map<string, string>();

  if (process.platform === "darwin" || process.platform === "win32")
    for (const path of paths) folded.set(path.normalize("NFC").toLowerCase(), path);

  return (path) => {
    const absolute = isAbsolute(path) ? path : resolve(cwd, path);
    const inside = isWithin(root, absolute) ? absolute : resolved(absolute);

    if (!isWithin(root, inside)) return null;
    const name = relative(root, inside).split(sep).join("/");

    return paths.has(name) ? name : (folded.get(name.normalize("NFC").toLowerCase()) ?? name);
  };
};

const editsIn = ({ patch }: ItemFileChange): Claim["edits"] =>
  patch === undefined || patch.truncated ? null : patchEdits(patch.diff);

/** An item that started after the window can't be in its diff. */
const within = ({ startedAt }: TurnItem, window: Window) =>
  startedAt == null || Date.parse(startedAt) <= window.to;

type FileChange = Extract<TurnItem, { _tag: "FileChange" }>;

type Command = Extract<TurnItem, { _tag: "CommandExecution" }>;

/** One still running may have written already; one refused or failed wrote nothing. */
const wrote = ({ status }: FileChange) => status !== "failed" && status !== "declined";

/** One agent's items, a session's or a Harness Subagent's, and when it worked. */
export interface Worklog {
  readonly items: ReadonlyArray<TurnItem>;
  /** Epoch ms; Infinity while it still works, when a write may not be recorded yet. */
  readonly during: Window;
  /** It ended without completing: its last write may be in no item. Read for a Teammate only. */
  readonly cut?: boolean;
}

/** Whether a Turn or Harness Subagent ended without completing, or no end of it was recorded. */
export const cutShort = ({ status, endedAt }: Pick<Turn, "status" | "endedAt">): boolean =>
  endedAt !== null && status !== "completed";

const startOf = ({ startedAt }: TurnItem) => (startedAt == null ? null : Date.parse(startedAt));

const speaks = (item: TurnItem) =>
  TurnItem.guards.AssistantMessage(item) || TurnItem.guards.Reasoning(item);

/** When an item ran, at the most: no end is recorded, but the agent speaks again only after it. */
const spanIn = ({ items, during }: Worklog) => {
  const spoke = items
    .flatMap((item) => (speaks(item) ? (startOf(item) ?? []) : []))
    .toSorted((a, b) => a - b);

  return (item: TurnItem): Window => {
    const from = startOf(item);

    return from === null
      ? during
      : { from, to: spoke.find((at) => at > from) ?? Math.max(during.to, from) };
  };
};

/** Whether what a command started may still run once its call has returned. */
const outlasts = (item: Command) =>
  item.backgroundTaskId != null ||
  item.processFinished === false ||
  item.status === "running" ||
  leavesRunning(item.sentCommand ?? item.command);

/** Whether a command's text leaves something running that its Harness, reporting its task, doesn't know. */
export const outlastsItsTask = (item: Command) =>
  item.backgroundTaskId == null || leavesRunning(item.sentCommand ?? item.command);

const mayRun = (item: Command) => item.status !== "declined" && !isReadOnlyCommand(item.command);

/**
 * How long an item may write with no record of where: `during` its call, or from then on (`after`);
 * null when it can't. A tool of unknown effect counts.
 */
const writesUnseen = Match.type<TurnItem>().pipe(
  Match.withReturnType<"during" | "after" | null>(),
  Match.tag("CommandExecution", (item) => {
    if (!mayRun(item)) return null;

    if (outlasts(item)) return "after";

    // One the Daemon saw leave the tree as it was wrote nothing.
    return item.changes === undefined ? "during" : null;
  }),
  Match.tag("ToolCall", ({ kind }) =>
    kind == null || kind === "mcp" || kind === "other" ? "during" : null
  ),
  Match.orElse(() => null)
);

/** Whether a command may write once its call, and so its Turn, is over. */
export const mayRunOn = (item: Command) => writesUnseen(item) === "after";

/** `log` with only the items that may have been at work since `from`. */
export const workAfter = (log: Worklog, from: number): Worklog => {
  const spanOf = spanIn(log);

  return { ...log, items: log.items.filter((item) => spanOf(item).to > from) };
};

/** A checkout, as a session at work outside it may reach it. */
export interface Away {
  readonly root: string;
  /** Reads a command's text as the root's volume reads paths; `names` are as it gives them. */
  readonly spelled: (text: string) => string;
  /** `rootNames` of it. */
  readonly names: ReadonlyArray<string>;
  /** The session's own folder when that lies inside `root` (a nested repository or Worktree). */
  readonly inner: { readonly path: string; readonly names: ReadonlyArray<string> } | null;
}

export const awayFrom = (root: string, names: ReadonlyArray<string>, own: string): Away => {
  const there = resolvedPath(own);
  const spelled = spellingOn(root);
  const each = (paths: ReadonlyArray<string>) => [...new Set(paths.map(spelled))];

  const inner =
    there !== root && isWithin(root, there) ? { path: there, names: each([there, own]) } : null;

  return { root, spelled, names: each(names), inner };
};

/** Goes on with the folder's name (`app.worktrees`), so it isn't that folder. */
const GOES_ON = /^[\w.-]/;

/** The folder's name ends here, or a path in it goes on; anything less clear isn't that folder. */
const ENDS = /^["']?(?:[/\s;&|)]|$)/;

/** A `..` step, wherever it stands: the command may leave the folder it starts in. */
const CLIMBS = /(?<![\w.-])\.\.(?![\w.-])/;

/** `text` without the paths in `inner`; all of it when a step in it, quoted or not, goes up. */
const withoutInner = (text: string, inner: string) =>
  CLIMBS.test(text.replace(/["'\\]/g, ""))
    ? text
    : text.split(inner).reduce((left, rest) => left + (ENDS.test(rest) ? "\0" : inner) + rest);

/** Whether a command's text names the checkout, other than by a session's own folder in it. */
const namesRoot = ({ spelled, names, inner }: Away, written: string) => {
  const text = spelled(written);
  const read = inner === null ? text : inner.names.reduce(withoutInner, text);

  return names.some((name) => read.split(name).some((rest, at) => at > 0 && !GOES_ON.test(rest)));
};

/**
 * Whether a command of a session at work in another repository may have written in the checkout: it
 * ran there or names it, past the session's own folder when that lies inside.
 */
const reaches = (away: Away, item: Command) => {
  if (!mayRun(item)) return false;
  const at = resolvedPath(item.cwd);

  const ranHere =
    isWithin(away.root, at) && (away.inner === null || !isWithin(away.inner.path, at));

  return ranHere || namesRoot(away, item.sentCommand ?? item.command);
};

/** Whether an item of a session at work elsewhere may have changed a file under `root`. */
export const writesUnder = (away: Away, pathOf: PathOf, item: TurnItem): boolean =>
  Match.value(item).pipe(
    Match.tag(
      "FileChange",
      (change) => wrote(change) && change.changes.some(({ path }) => pathOf(path) !== null)
    ),
    Match.tag("CommandExecution", (command) => reaches(away, command)),
    Match.orElse(() => false)
  );

/** Whose items are read, and where: `away` when the session works elsewhere. */
interface Reading {
  readonly pathOf: PathOf;
  readonly window: Window;
  readonly away: Away | null;
}

/** Collects claims by path from any number of item lists. */
export class WriterBuilder {
  private readonly claims = new Map<string, Array<Claim>>();
  private readonly unlistedAfter: Array<string> = [];
  private readonly unseen: Array<Window> = [];
  /** When one at work elsewhere may have written, unrecorded, once it is known to write here. */
  private readonly unseenAway: Array<Window> = [];
  private unsettledFrom = Infinity;
  /** From when one at work elsewhere still runs: it may be writing here once anything of its has. */
  private awayFrom = Infinity;
  private before = false;

  add(path: string, claim: Claim): void {
    const known = this.claims.get(path);

    if (known === undefined) this.claims.set(path, [claim]);
    else known.push(claim);
  }

  read(log: Worklog, reading: Reading): void {
    const { pathOf, window, away } = reading;
    const spanOf = spanIn(log);

    for (const item of log.items) {
      if (!within(item, window)) continue;

      Match.value(item).pipe(
        Match.tag("FileChange", (change) => this.fileChange(change, pathOf)),
        Match.tag("CommandExecution", (command) =>
          this.command(command, pathOf, spanOf(command), log.during.from)
        ),
        Match.orElse(() => undefined)
      );

      const how = away === null ? writesUnseen(item) : unseenFrom(away, item);

      if (how === null) continue;
      const { from, to } = spanOf(item);
      this.unseen.push({ from, to: how === "after" ? Infinity : to });
    }

    this.ended(log, reading);
  }

  /** What an agent may have written in no item: its last write once cut short, the next while at work. */
  private ended(log: Worklog, { window, away }: Reading): void {
    if (log.cut === true && log.during.to > window.from)
      (away === null ? this.unseen : this.unseenAway).push(log.during);

    if (log.during.to !== Infinity) return;

    if (away === null) this.unsettledFrom = Math.min(this.unsettledFrom, log.during.from);
    else this.awayFrom = Math.min(this.awayFrom, log.during.from);
  }

  /** A command that may still run after its Turn, though no snapshot or later item says so. */
  runsOn(item: Command, during: Window, away: Away | null): void {
    (away === null || reaches(away, item) ? this.unseen : this.unseenAway).push(during);
  }

  /** One at work elsewhere is known to have written here, though not since the window began. */
  wroteBefore(): void {
    this.before = true;
  }

  build(): Writer {
    const wroteHere = this.before || this.claims.size + this.unseen.length > 0;

    return {
      claims: this.claims,
      unlistedAfter: this.unlistedAfter,
      unseen: wroteHere ? [...this.unseen, ...this.unseenAway] : this.unseen,
      unsettledFrom: wroteHere ? Math.min(this.unsettledFrom, this.awayFrom) : this.unsettledFrom,
    };
  }

  private fileChange(item: FileChange, pathOf: PathOf): void {
    if (wrote(item)) this.each(item.changes, pathOf, () => ({ how: "edit" }));
  }

  private command(item: Command, pathOf: PathOf, at: Window, turnFrom: number): void {
    const changes = item.changes ?? [];

    // A name without its patch may have changed since an earlier command (ADR 0117).
    this.each(changes, pathOf, (edits) => ({
      how: "command",
      at: edits === null ? { ...at, from: Math.min(turnFrom, at.from) } : at,
    }));
    const last = changes.at(-1);

    if (last === undefined || (item.moreChanges ?? 0) === 0) return;
    const path = pathOf(last.path);

    if (path !== null) this.unlistedAfter.push(path);
  }

  private each(
    changes: ReadonlyArray<ItemFileChange>,
    pathOf: PathOf,
    claimed: (edits: Claim["edits"]) => Omit<Claim, "edits">
  ): void {
    for (const change of changes) {
      const path = pathOf(change.path);
      const edits = editsIn(change);

      if (path !== null) this.add(path, { ...claimed(edits), edits });
    }
  }
}

/** `writesUnseen` for a session at work elsewhere: no snapshot of its was of this checkout. */
const unseenFrom = (away: Away, item: TurnItem) =>
  TurnItem.guards.CommandExecution(item) && reaches(away, item)
    ? outlasts(item)
      ? "after"
      : "during"
    : null;

/**
 * Whether an item could have changed a file: a session that only read and talked leaves the other
 * alone in the checkout.
 */
export const mayWrite = (item: TurnItem, window: Window): boolean =>
  within(item, window) &&
  (writesUnseen(item) !== null ||
    (TurnItem.guards.FileChange(item) && wrote(item)) ||
    (TurnItem.guards.CommandExecution(item) && (item.changes ?? []).length > 0));

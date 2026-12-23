/**
 * What a session's items say it wrote (ADR 0153): its file tools' changes, and the files the tree
 * changed while its shell commands ran (ADR 0117), by path in the repository.
 */
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ItemFileChange, TurnItem } from "@polaris/protocol";
import { Match } from "effect";
import { isWithin, realPathOrNull } from "../../files/fs.ts";
import { isReadOnlyCommand } from "../../harness/readOnlyCommand.ts";
import { patchEdits } from "./edits.ts";
import { leavesRunning } from "./leavesRunning.ts";
import type { Window } from "./neighbours.ts";
import type { Claim, Writer } from "./verdicts.ts";

export type PathOf = (path: string) => string | null;

/** `path` with the symlinks above it resolved, however much of it exists: a deleted file has none. */
const resolved = (path: string): string => {
  const whole = realPathOrNull(dirname(path));

  if (whole !== null) return join(whole, basename(path));
  const parent = dirname(path);

  return parent === path ? path : join(resolved(parent), basename(path));
};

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

/** Collects claims by path from any number of item lists. */
export class WriterBuilder {
  private readonly claims = new Map<string, Array<Claim>>();
  private readonly unlistedAfter: Array<string> = [];

  add(path: string, claim: Claim): void {
    const known = this.claims.get(path);

    if (known === undefined) this.claims.set(path, [claim]);
    else known.push(claim);
  }

  items(items: ReadonlyArray<TurnItem>, pathOf: PathOf, window: Window): void {
    for (const item of items) {
      if (!within(item, window)) continue;

      Match.value(item).pipe(
        Match.tag("FileChange", (change) => this.fileChange(change, pathOf)),
        Match.tag("CommandExecution", (command) => this.command(command, pathOf)),
        Match.orElse(() => undefined)
      );
    }
  }

  build(): Writer {
    return { claims: this.claims, unlistedAfter: this.unlistedAfter };
  }

  private fileChange(item: FileChange, pathOf: PathOf): void {
    if (wrote(item)) this.each(item.changes, "edit", pathOf);
  }

  private command(item: Command, pathOf: PathOf): void {
    const changes = item.changes ?? [];
    this.each(changes, "command", pathOf);
    const last = changes.at(-1);

    if (last === undefined || (item.moreChanges ?? 0) === 0) return;
    const path = pathOf(last.path);

    if (path !== null) this.unlistedAfter.push(path);
  }

  private each(changes: ReadonlyArray<ItemFileChange>, how: Claim["how"], pathOf: PathOf): void {
    for (const change of changes) {
      const path = pathOf(change.path);

      if (path !== null) this.add(path, { how, edits: editsIn(change) });
    }
  }
}

/**
 * One the Daemon saw leave the tree as it was wrote nothing. In the background, or with something
 * left running behind it, it still may.
 */
const commandMayWrite = (item: Command) =>
  !isReadOnlyCommand(item.command) &&
  (item.backgroundTaskId != null ||
    item.changes === undefined ||
    item.changes.length > 0 ||
    leavesRunning(item.sentCommand ?? item.command));

/**
 * Whether an item could have changed a file: a session that only read and talked leaves the other
 * alone in the checkout. A tool of unknown effect counts as writing.
 */
export const mayWrite = (item: TurnItem, window: Window): boolean =>
  within(item, window) &&
  Match.value(item).pipe(
    Match.tag("FileChange", wrote),
    Match.tag("CommandExecution", commandMayWrite),
    Match.tag("ToolCall", ({ kind }) => kind == null || kind === "mcp" || kind === "other"),
    Match.orElse(() => false)
  );

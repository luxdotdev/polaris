/** The git behind an attributed diff (ADR 0153): what changed, line by line, and the trees shown. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { indexDiff } from "../diffIndex.ts";
import { GitOutputTooLarge, gitText, runDiff, runGit } from "../git.ts";
import { type PlacedEdit, placedEdits, withoutEdits } from "./edits.ts";

export interface ChangedEntry {
  readonly path: string;
  readonly status: "added" | "modified" | "deleted";
  readonly before: TreeEntry;
  readonly after: TreeEntry;
}

/** A path's mode and object in a tree; all zeros where it has none. */
interface TreeEntry {
  readonly mode: string;
  readonly object: string;
}

const decoder = new TextDecoder();

const STATUS: ReadonlyMap<string, ChangedEntry["status"]> = new Map([
  ["A", "added"],
  ["D", "deleted"],
]);

/** Every path that differs between two trees, a rename as its two halves. */
export const changedEntries = async (
  root: string,
  before: string,
  after: string
): Promise<ReadonlyArray<ChangedEntry>> => {
  const { stdout } = await runDiff(root, [
    "diff-tree",
    "-r",
    "--raw",
    "-z",
    "--no-renames",
    "--no-abbrev",
    before,
    after,
  ]);

  const fields = decoder.decode(stdout).split("\0");
  const entries: Array<ChangedEntry> = [];

  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [oldMode = "", newMode = "", old = "", now = "", status = ""] =
      fields[at]!.slice(1).split(" ");

    entries.push({
      path: fields[at + 1]!,
      status: STATUS.get(status) ?? "modified",
      before: { mode: oldMode, object: old },
      after: { mode: newMode, object: now },
    });
  }

  return entries;
};

/** The renames git sees between two trees, as [from, to]. */
export const renamesBetween = async (
  root: string,
  before: string,
  after: string
): Promise<ReadonlyArray<readonly [string, string]>> => {
  const { stdout } = await runGit(root, [
    "diff-tree",
    "-r",
    "--name-status",
    "-z",
    "-M",
    "--diff-filter=R",
    before,
    after,
  ]);

  const fields = decoder.decode(stdout).split("\0");
  const renames: Array<readonly [string, string]> = [];

  for (let at = 0; at + 2 < fields.length; at += 3)
    renames.push([fields[at + 1]!, fields[at + 2]!]);

  return renames;
};

export interface TreePair {
  readonly before: string;
  readonly after: string;
}

/** Each revision's tree, in order; null for one that is gone. One git, however many. */
export const treesOf = async (
  root: string,
  revisions: ReadonlyArray<string>
): Promise<ReadonlyArray<string | null>> => {
  if (revisions.length === 0) return [];

  const listed = await gitText(root, ["cat-file", "--batch-check"], {
    stdin: `${revisions.map((revision) => `${revision}^{tree}`).join("\n")}\n`,
  });

  return listed.split("\n").map((line) => /^([0-9a-f]+) tree \d+$/.exec(line)?.[1] ?? null);
};

/** The paths each pair of trees differs in, in order. One git, however many. */
export const pathsChanged = async (
  root: string,
  pairs: ReadonlyArray<TreePair>
): Promise<ReadonlyArray<ReadonlyArray<string>>> => {
  if (pairs.length === 0) return [];

  const { stdout } = await runGit(
    root,
    ["diff-tree", "--stdin", "-r", "--name-only", "-z", "--no-renames"],
    { stdin: pairs.map(({ before, after }) => `${before} ${after}\n`).join("") }
  );

  // Each pair is echoed on a line of its own, then its paths, each ended by a NUL.
  let rest = decoder.decode(stdout);
  const out: Array<ReadonlyArray<string>> = [];

  for (const [at, pair] of pairs.entries()) {
    rest = rest.slice(`${pair.before} ${pair.after}\n`.length);
    const next = pairs[at + 1];
    const header = next === undefined ? null : `${next.before} ${next.after}\n`;
    const end = header === null ? rest.length : endOf(rest, header);
    out.push(
      rest
        .slice(0, end)
        .split("\0")
        .filter((path) => path !== "")
    );
    rest = rest.slice(end);
  }

  return out;
};

/** Where `header` starts: at once, or after a path's NUL. */
const endOf = (text: string, header: string) => {
  if (text.startsWith(header)) return 0;
  const at = text.indexOf(`\0${header}`);

  return at === -1 ? text.length : at + 1;
};

/** The diff of the contested files is read this far; past it none of them is compared. */
const MAX_CONTESTED_BYTES = 16 * 1024 * 1024;

const MAX_CONTESTED_FILES = 500;

/** Each path's edits between two trees; one missing from the answer has no lines to compare. */
export const editsBetween = async (
  root: string,
  { before, after }: TreePair,
  paths: ReadonlyArray<string>
): Promise<ReadonlyMap<string, ReadonlyArray<PlacedEdit>>> => {
  if (paths.length === 0 || paths.length > MAX_CONTESTED_FILES) return new Map();

  const unlessTooLarge = (cause: unknown) => {
    if (cause instanceof GitOutputTooLarge) return null;

    throw cause;
  };

  const diff = await runGit(
    root,
    [
      "--literal-pathspecs",
      "diff",
      "-U0",
      "--inter-hunk-context=0",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      before,
      after,
      "--",
      ...paths,
    ],
    { maxOutputBytes: MAX_CONTESTED_BYTES }
  ).catch(unlessTooLarge);

  if (diff === null) return new Map();

  return new Map(
    indexDiff(diff.stdout).flatMap(({ path, offset, length, binary }) =>
      binary
        ? []
        : [[path, placedEdits(decoder.decode(diff.stdout.subarray(offset, offset + length)))]]
    )
  );
};

/** Bytes as text one character each, so a file in any encoding comes back as it was. */
const readBlob = async (root: string, object: string) =>
  Buffer.from((await runGit(root, ["cat-file", "blob", object])).stdout).toString("latin1");

/** The file at `entry` with a session's `edits` undone, written as a blob: what its diff starts from. */
export const undoneEntry = async (
  root: string,
  entry: ChangedEntry,
  edits: ReadonlyArray<PlacedEdit>
): Promise<TreeEntry> => {
  const before = await readBlob(root, entry.before.object);
  const after = await readBlob(root, entry.after.object);

  const object = await gitText(root, ["hash-object", "-w", "--stdin"], {
    stdin: Buffer.from(withoutEdits(before, after, edits), "latin1"),
  });

  return { mode: entry.after.mode, object };
};

/** `start` with some paths' entries replaced, written as a tree through a scratch index. */
export const treeWith = async (
  root: string,
  start: string,
  entries: ReadonlyMap<string, TreeEntry>
): Promise<string> => {
  const dir = mkdtempSync(join(tmpdir(), "polaris-attribute-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };

  try {
    await runGit(root, ["read-tree", start], { env });

    if (entries.size > 0)
      await runGit(root, ["update-index", "--add", "--replace", "-z", "--index-info"], {
        env,
        stdin: [...entries]
          .map(
            ([path, { mode, object }]) => `${Number(mode) === 0 ? "0" : mode} ${object}\t${path}\0`
          )
          .join(""),
      });

    return await gitText(root, ["write-tree"], { env });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** `after` with what `change` shows taken back: diffing from it to `after` gives exactly that change. */
export const shownFrom = async (
  root: string,
  after: string,
  change: { readonly base: string; readonly head: string }
): Promise<string> => {
  const shown = await changedEntries(root, change.base, change.head);

  return treeWith(root, after, new Map(shown.map(({ path, before }) => [path, before])));
};

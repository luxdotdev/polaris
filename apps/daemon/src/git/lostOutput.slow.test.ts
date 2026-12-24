/** A git that exits 0 while its output never arrives (ENG-1757): the answer fails, it isn't "nothing". */
import { afterEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { revertLaterTurns } from "../accept/revert.ts";
import { revertConflicts } from "../accept/shared.ts";
import { SessionId } from "@polaris/protocol";
import { addedLines } from "../rules/addedLines.ts";
import { changedEntries } from "./attribution/trees.ts";
import { computeDiff, DiffSpec } from "./diff.ts";
import { GitOutputLost, gitText } from "./git.ts";
import { gitStatus } from "./status.ts";
import { commitAll, makeRepo, removeTempDir, write } from "./testing.ts";
import { treeChanges } from "./treeChanges.ts";
import { listWorktrees } from "./WorktreeTracker.ts";

const cleanup: Array<string> = [];

const spies: Array<Mock<typeof Bun.spawn>> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();

  for (const dir of cleanup.splice(0)) removeTempDir(dir);
});

/** From here every git running `command` really runs, but its output is lost. */
const losing = (command: string) => {
  const real = Bun.spawn.bind(Bun);
  const spy = spyOn(Bun, "spawn");
  spies.push(spy);

  const spawn = (...args: Parameters<typeof Bun.spawn>) => {
    const child = real(...args);
    const argv: unknown = args[0];

    return Array.isArray(argv) && argv.includes(command)
      ? Object.defineProperty(child, "stdout", { value: new Blob([]).stream() })
      : child;
  };

  // SAFETY: the same call as the one it stands in for, whatever its overload.
  spy.mockImplementation(spawn as typeof Bun.spawn);
};

/** A repository with two commits, `from` and `to`, that differ in `a.txt`. */
const changed = async () => {
  const root = await makeRepo({ "a.txt": "one\n", "b.txt": "b\n" });
  cleanup.push(root);
  const from = await gitText(root, ["rev-parse", "HEAD"]);
  write(root, "a.txt", "two\n");
  const to = await commitAll(root, "second");

  return { root, from, to };
};

const range = (base: string, head: string) => DiffSpec.cases.Range.make({ base, head });

type Changed = Awaited<ReturnType<typeof changed>>;

describe("lost output is an error where an empty answer means something", () => {
  test.each<[string, string, (repo: Changed) => Promise<object>]>([
    ["a status, which would read as clean", "status", ({ root }) => gitStatus(root)],
    ["the worktrees, which would read as removed", "worktree", ({ root }) => listWorktrees(root)],
    ["a diff", "diff", ({ root, from, to }) => computeDiff(root, range(from, to))],
    ["what a Turn changed", "diff-tree", ({ root, from, to }) => changedEntries(root, from, to)],
    [
      "what a command changed",
      "diff-tree",
      ({ root, from, to }) => treeChanges(root, from, to, { patches: true }),
    ],
    ["the lines the Rules check", "diff", ({ root, from, to }) => addedLines(root, from, to)],
    [
      "the files another Agent Session changed, before a revert",
      "diff",
      ({ root, from, to }) =>
        revertConflicts({
          root,
          sessionId: SessionId.make("mine"),
          after: null,
          paths: new Set(["a.txt"]),
          sessions: [
            {
              session: { id: SessionId.make("theirs"), title: "Theirs", cwd: root },
              turns: [{ checkpointBefore: from, checkpointAfter: to, endedAt: null }],
            },
          ],
        }),
    ],
  ])("%s", async (_name, command, read) => {
    const repo = await changed();
    losing(command);

    expect(await read(repo).catch((cause: unknown) => cause)).toBeInstanceOf(GitOutputLost);
  });

  test("a revert deletes nothing when the accepted Turn's files don't arrive", async () => {
    const { root, from, to } = await changed();
    losing("ls-tree");

    const reverted = await revertLaterTurns(root, from, [{ before: from, after: to }]).catch(
      (cause: unknown) => cause
    );

    expect(reverted).toBeInstanceOf(GitOutputLost);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("two\n");
  });
});

test("a tree that only adds an empty subtree has no file changes", async () => {
  const { root } = await changed();
  const before = await gitText(root, ["rev-parse", "HEAD^{tree}"]);
  const entries = await gitText(root, ["ls-tree", before]);
  const empty = await gitText(root, ["mktree"], { stdin: "" });

  const after = await gitText(root, ["mktree"], {
    stdin: `${entries}\n040000 tree ${empty}\tempty\n`,
  });

  expect(after).not.toBe(before);
  expect(await treeChanges(root, before, after, { patches: true })).toEqual({
    changes: [],
    more: 0,
  });
});

test("nothing changed is still an answer, and so is a tree that is really empty", async () => {
  const { root, to } = await changed();

  expect((await gitStatus(root)).entries).toEqual([]);
  expect((await computeDiff(root, range(to, to))).files).toBe(0);
  expect(await changedEntries(root, to, to)).toEqual([]);

  // Touched but the same: git's stat says changed, its content doesn't.
  write(root, "a.txt", "two\n");
  expect(
    await revertConflicts({
      root,
      sessionId: SessionId.make("mine"),
      after: null,
      paths: new Set(["a.txt"]),
      sessions: [
        {
          session: { id: SessionId.make("theirs"), title: "Theirs", cwd: root },
          turns: [{ checkpointBefore: to, checkpointAfter: null, endedAt: null }],
        },
      ],
    })
  ).toEqual([]);

  const bare = await makeRepo({});
  cleanup.push(bare);
  write(bare, "gone.txt", "made later\n");
  const made = await commitAll(bare, "made");
  const empty = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

  expect(await revertLaterTurns(bare, empty, [{ before: empty, after: made }])).toEqual([
    "gone.txt",
  ]);
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { TurnItem } from "@polaris/protocol";
import { Effect } from "effect";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { CommandCodes } from "./commandCode.ts";
import {
  commandItem,
  HeldTree,
  passedItem,
  treeId,
  TURN,
  WORKER,
  workerModel,
} from "./commandCode.testing.ts";

let dir = "";

let cwd = "";

let tree = new HeldTree();

beforeEach(() => {
  dir = realpathSync.native(newTempDir("command-code-"));
  cwd = join(dir, "worktree");
  mkdirSync(cwd);
  tree = new HeldTree();
});

afterEach(() => {
  removeTempDir(dir);
});

const of = (item: TurnItem) => ({ sessionId: WORKER, turnId: TURN, item });

const ranOn = (item: TurnItem | null) =>
  item !== null && TurnItem.guards.CommandExecution(item) ? item.ranOn : undefined;

const codesOf = (waitMs = 60_000, model = workerModel(cwd)) => {
  const codes = new CommandCodes(tree.snapshots, waitMs);

  return {
    seen: (item: TurnItem) => Effect.runPromise(codes.seen(model, of(item))),
    completed: (item: TurnItem, kept = item) =>
      Effect.runPromise(codes.completed(model, of(item), kept)),
  };
};

/** Reads the snapshot that is asked for next, after `work` began. */
const settling = async <A>(work: Promise<A>) => {
  while (tree.pending === 0) await Bun.sleep(1);
  await tree.settle();

  return work;
};

test("a pass is recorded with the tree that was there before and after it", async () => {
  const codes = codesOf();
  await codes.seen(commandItem(cwd));
  await tree.settle();
  const { item, late } = await settling(codes.completed(passedItem(cwd)));

  expect(ranOn(item)).toEqual({ root: cwd, tree: treeId(1) });
  expect(late).toBeNull();
});

test("a pass during which the files changed is recorded without a tree", async () => {
  const codes = codesOf();
  await codes.seen(commandItem(cwd));
  await tree.settle();
  tree.version = 2;
  const { item } = await settling(codes.completed(passedItem(cwd)));

  expect(ranOn(item)).toEqual({ root: cwd, tree: null });
});

test("a tree still being read when the command ended is no tree from before it", async () => {
  const codes = codesOf();
  await codes.seen(commandItem(cwd));
  tree.version = 2;
  const { item } = await codes.completed(passedItem(cwd));
  await tree.settle();

  expect(ranOn(item)).toBeUndefined();
});

test("a tree that comes after the wait completes the newest item again", async () => {
  const codes = codesOf(1);
  await codes.seen(commandItem(cwd));
  await tree.settle();
  const first = await codes.completed(passedItem(cwd));
  const again = await codes.completed(passedItem(cwd, { output: "3 pass" }));
  const late = await settling(Effect.runPromise(first.late!));

  expect(ranOn(first.item)).toBeUndefined();
  expect(again.late).toBeNull();
  expect(late).toMatchObject({ output: "3 pass", ranOn: { root: cwd, tree: treeId(1) } });
});

test("a late tree completes the item as it was redacted, found by the command as it ran", async () => {
  const worktree = join(cwd, "hidden");
  mkdirSync(worktree);
  const codes = codesOf(1);
  const ran = { command: `cd ${worktree} && bun test`, output: "token hidden" };
  const shown = { command: `cd ${join(cwd, "[secret]")} && bun test`, output: "token [secret]" };
  await codes.seen(commandItem(cwd, ran));
  await tree.settle();
  const { item, late } = await codes.completed(passedItem(cwd, ran), passedItem(cwd, shown));
  const again = await settling(Effect.runPromise(late!));

  expect(item).toMatchObject(shown);
  expect(again).toMatchObject({ ...shown, ranOn: { root: cwd, tree: treeId(1) } });
});

test("Claude Code's own snapshots around a command are used, and no others taken", async () => {
  const codes = codesOf(60_000, workerModel(cwd, "claude"));
  const scope = { cwd, sessionId: WORKER, turnId: TURN };
  await settling(tree.snapshots.started("c1", scope));
  await codes.seen(commandItem(cwd));
  const completing = codes.completed(passedItem(cwd));
  await settling(tree.snapshots.ended("c1"));

  expect(ranOn((await completing).item)).toEqual({ root: cwd, tree: treeId(1) });
  expect(tree.asked).toBe(2);
});

test("a background run counts from its launch, not from the call that collected it", async () => {
  const codes = codesOf();
  await codes.seen(commandItem(cwd));
  await tree.settle();
  await codes.completed(passedItem(cwd, { processFinished: false }));
  tree.version = 2;
  await codes.seen(commandItem(cwd, { id: "c2" }));
  await tree.settle();

  const { item } = await settling(
    codes.completed(passedItem(cwd, { id: "c2", backgroundTaskId: "shell-1" }))
  );

  expect(ranOn(item)).toEqual({ root: cwd, tree: null });
});

test("of two background runs of the same command, neither says what it ran on", async () => {
  const codes = codesOf();

  for (const id of ["c1", "c2"]) {
    await codes.seen(commandItem(cwd, { id }));
    await tree.settle();
    await codes.completed(passedItem(cwd, { id, processFinished: false }));
  }

  const { item } = await codes.completed(passedItem(cwd, { id: "c3", backgroundTaskId: "s1" }));

  expect(ranOn(item)).toBeUndefined();
});

test("a pass in another directory is recorded with that directory and no tree", async () => {
  const elsewhere = join(dir, "elsewhere");
  mkdirSync(elsewhere);
  const codes = codesOf();
  const fields = { command: `cd ${elsewhere} && bun test` };
  await codes.seen(commandItem(cwd, fields));
  const { item } = await codes.completed(passedItem(cwd, fields));

  expect(ranOn(item)).toEqual({ root: elsewhere, tree: null });
});

test.each([
  ["a session outside any Constellation", () => workerModel(cwd, "codex", null), {}],
  ["a command that only reads", () => workerModel(cwd), { command: "git status" }],
  ["a command the user typed", () => workerModel(cwd), { origin: "user" as const }],
])("%s costs no snapshot", async (_, model, fields) => {
  const codes = codesOf(60_000, model());
  await codes.seen(commandItem(cwd, fields));
  const { item } = await codes.completed(passedItem(cwd, fields));

  expect(tree.asked).toBe(0);
  expect(ranOn(item)).toBeUndefined();
});

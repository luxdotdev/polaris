import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { TurnItem } from "@polaris/protocol";
import { Effect, identity, Redacted } from "effect";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { sessionSecretFiles } from "../secrets/sessionFiles.ts";
import { CommandCodes, type Kept } from "./commandCode.ts";
import {
  commandItem,
  HeldTree,
  passedItem,
  remoteLeadModel,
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
    completed: (item: TurnItem, kept: Kept = { item, redactText: identity }) =>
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

test("a secret discarded while the tree is read stays out of the item and its directory", async () => {
  const secret = "tskey-auth-abc123";
  const worktree = join(dir, secret);
  mkdirSync(worktree);
  const ran = passedItem(worktree, { output: `token ${secret}` });

  const again = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const files = yield* sessionSecretFiles(join(dir, "secrets"));
        const path = files.reserve(WORKER);
        yield* files.write(WORKER, path, Redacted.make(secret));
        const codes = codesOf(1, workerModel(worktree));
        yield* Effect.promise(() => codes.seen(commandItem(worktree)));
        yield* Effect.promise(() => tree.settle());
        const kept = { item: files.redact(ran), redactText: files.redactorNow() };
        const { late } = yield* Effect.promise(() => codes.completed(ran, kept));
        yield* files.discard(path);

        return yield* Effect.promise(() => settling(Effect.runPromise(late!)));
      })
    )
  );

  expect(again).toMatchObject({
    output: "token [secret]",
    ranOn: { root: join(dir, "[secret]"), tree: treeId(1) },
  });
  expect(JSON.stringify(again)).not.toContain(secret);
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
  const fields = { command: `cd '${elsewhere}' && bun test` };
  await codes.seen(commandItem(cwd, fields));
  const { item } = await codes.completed(passedItem(cwd, fields));

  expect(ranOn(item)).toEqual({ root: elsewhere, tree: null });
});

test("from an unknown start, only a command that first changes to a full path is placed", async () => {
  const codes = codesOf();

  const run = async (id: string, command: string) => {
    const fields = { id, command, realCwd: null };
    await codes.seen(commandItem(cwd, fields));

    if (tree.pending > 0) await tree.settle();
    const completing = codes.completed(passedItem(cwd, fields));

    return ranOn((id === "c1" ? await settling(completing) : await completing).item);
  };

  expect(await run("c1", `cd '${cwd}' && bun test`)).toEqual({ root: cwd, tree: treeId(1) });
  expect(await run("c2", "bun test")).toBeUndefined();
  expect(await run("c3", "cd pkg && bun test")).toBeUndefined();
  // A `cd` relative to a start nobody knows, whatever its `..`s would reach from the root.
  const fromRoot = cwd.slice(parse(cwd).root.length);
  expect(await run("c5", `cd '../${fromRoot}' && bun test`)).toBeUndefined();
  expect(await run("c6", `cd .. && cd '${fromRoot}' && bun test`)).toBeUndefined();
  expect(await run("c4", `bun lint && cd '${cwd}' && bun test`)).toBeUndefined();
});

test("a command whose start is said after it is first seen is read where that is", async () => {
  const codes = codesOf();
  await codes.seen(commandItem(cwd, { realCwd: null }));
  expect(tree.pending).toBe(0);
  await codes.seen(commandItem(cwd));
  expect(tree.pending).toBe(1);
  await tree.settle();
  const { item } = await settling(codes.completed(passedItem(cwd)));

  expect(ranOn(item)).toEqual({ root: cwd, tree: treeId(1) });
});

test("a Lead's pass elsewhere names its directory while every Attempt runs on another Host", async () => {
  const codes = codesOf(60_000, remoteLeadModel(cwd));
  await codes.seen(commandItem(cwd));
  const { item } = await codes.completed(passedItem(cwd));

  expect(ranOn(item)).toEqual({ root: cwd, tree: null });
});

test("a pass that started elsewhere and went on into a checkout isn't said to be elsewhere", async () => {
  const codes = codesOf();
  const fields = { command: `bun lint && cd '${cwd}' && bun test` };
  await codes.seen(commandItem(dir, fields));
  const { item } = await codes.completed(passedItem(dir, fields));

  expect(ranOn(item)).toBeUndefined();
});

test("a cd to a file leaves the command where it was, so where it ran isn't known", async () => {
  writeFileSync(join(cwd, "file"), "");
  const codes = codesOf();
  const fields = { command: "cd file; bun test" };
  await codes.seen(commandItem(cwd, fields));
  await tree.settle();
  const { item } = await codes.completed(passedItem(cwd, fields));

  expect(ranOn(item)).toBeUndefined();
});

test("a command nested too deep to read is recorded without its code", async () => {
  const codes = codesOf();
  const fields = { command: `zsh -lc ${"$(".repeat(100_000)}` };
  await codes.seen(commandItem(cwd, fields));
  const { item } = await codes.completed(passedItem(cwd, fields));

  expect(ranOn(item)).toBeUndefined();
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

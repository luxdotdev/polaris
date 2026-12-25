/** The newest run of a command that may have been in the worktree decides its receipt (ADR 0011). */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { type AgentSession, type DomainEvent, TurnId, TurnItem } from "@polaris/protocol";
import { Effect, identity, Result } from "effect";
import { CommandCodes } from "../engine/commandCode.ts";
import { treeId, workerModel } from "../engine/commandCode.testing.ts";
import { CommandPlaces } from "../engine/commandPlaces.ts";
import { CommandSnapshots } from "../git/commandSnapshots.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { LiveItem } from "../store/hub.ts";
import {
  claudeRun,
  codes,
  completed,
  lookupReceipt,
  turn,
  withEntries,
  WORKER,
} from "./claimDraft.testing.ts";

type Command = Extract<TurnItem, { readonly _tag: "CommandExecution" }>;

const T = TurnId.make("t1");

let dir = "";

let worktree = "";

let staging = "";

beforeEach(() => {
  dir = realpathSync.native(newTempDir("claim-newest-"));
  worktree = join(dir, "worktree");
  staging = join(dir, "staging");
  mkdirSync(worktree);
  mkdirSync(staging);
});

afterEach(() => {
  removeTempDir(dir);
});

/** What the Daemon records of `events`, in a tree too slow for Claude Code's own hooks to read. */
const recordedIn = async (
  events: ReadonlyArray<HarnessEvent>,
  harness: AgentSession["harness"] = "codex"
) => {
  const snapshots = new CommandSnapshots({
    snapshot: (root) => Promise.resolve({ root, tree: treeId(1), ms: 1_000 }),
  });

  await snapshots.current(worktree);
  const places = new CommandPlaces();
  const recorder = new CommandCodes(snapshots, 60_000);
  const model = workerModel(worktree, harness);
  const entries: Array<DomainEvent> = [];

  for (const event of events) {
    if (!HarnessEvent.$is("ItemUpdated")(event) && !HarnessEvent.$is("ItemCompleted")(event))
      continue;
    const item = await Effect.runPromise(places.located(WORKER, event.item));
    const of = { sessionId: WORKER, turnId: T, item };

    if (HarnessEvent.$is("ItemUpdated")(event)) await Effect.runPromise(recorder.seen(model, of));
    else {
      const kept = { item, redactText: identity<string> };
      const done = await Effect.runPromise(recorder.completed(model, of, kept));
      entries.push(completed(T, done.item));
    }
  }

  return entries;
};

const row = (id: string, command: string, fields: Partial<Command> = {}) =>
  TurnItem.cases.CommandExecution.make({
    id,
    command,
    cwd: staging,
    output: "",
    exitCode: null,
    status: "running",
    ...fields,
  });

const PASSED = { status: "completed", exitCode: 0 } as const;

const FAILED = { status: "failed", exitCode: 1 } as const;

/** One run of `command`, started in the staging directory unless `end` says otherwise. */
const run = (id: string, command: string, end: Partial<Command>) => {
  const cwd = end.cwd ?? staging;

  return [
    HarnessEvent.ItemUpdated({ turnId: T, item: row(id, command, { cwd }) }),
    HarnessEvent.ItemCompleted({ turnId: T, item: row(id, command, end) }),
  ];
};

const receipt = (
  entries: ReadonlyArray<DomainEvent>,
  command: string,
  harness: AgentSession["harness"] = "codex",
  running: ReadonlyArray<TurnItem> = []
) =>
  withEntries(
    (store) =>
      Effect.gen(function* () {
        for (const item of running)
          yield* store.publishEphemeral(
            LiveItem.ItemProgress({ sessionId: WORKER, turnId: T, item, subagentId: null })
          );

        return yield* Effect.result(lookupReceipt(store, { command }, worktree));
      }),
    [turn("t1", 0), ...entries],
    harness
  ).then(Result.match({ onFailure: (error) => codes(error)[0], onSuccess: (ref) => ref.itemId }));

const UNKNOWN = "E-RECEIPT-UNKNOWN";

test.each([
  ["failed", FAILED, "E-RECEIPT-FAILED"],
  ["passed", PASSED, "newer"],
  ["ended without an exit code", { status: "completed" }, UNKNOWN],
  ["was left running", { status: "completed", processFinished: false }, UNKNOWN],
  ["was refused, and so never ran", { status: "declined" }, "older"],
] as const)(
  "a command sent to the worktree from outside it: the newest run %s",
  async (_, end, expected) => {
    const command = `cd '${worktree}' && bun test`;

    const entries = await recordedIn([
      ...run("older", command, PASSED),
      ...run("newer", command, end),
    ]);

    expect(await receipt(entries, command)).toBe(expected);
  }
);

test("a run still in flight isn't passed over for an older pass", async () => {
  const command = `cd '${worktree}' && bun test`;
  const entries = await recordedIn(run("older", command, PASSED));
  const sent = { cwd: worktree, realCwd: worktree };

  expect(await receipt(entries, command, "codex", [row("newer", command)])).toBe(UNKNOWN);
  expect(await receipt(entries, command, "codex", [row("newer", "bun lint", sent)])).toBe("older");
});

test("a run that ends while the claim is looked up isn't missed", async () => {
  const command = `cd '${worktree}' && bun test`;

  const [older, newer] = await recordedIn([
    ...run("older", command, PASSED),
    ...run("newer", command, FAILED),
  ]);

  const found = await withEntries(
    (store) =>
      Effect.gen(function* () {
        yield* store.publishEphemeral(
          LiveItem.ItemProgress({
            sessionId: WORKER,
            turnId: T,
            item: row("newer", command),
            subagentId: null,
          })
        );

        const end = store.commit({ commandId: null, decide: () => Effect.succeed([newer!]) });

        const readTurns: typeof store.readTurns = (options) =>
          Effect.andThen(Effect.orDie(end), store.readTurns(options));

        return yield* Effect.flip(lookupReceipt({ ...store, readTurns }, { command }, worktree));
      }),
    [turn("t1", 0), older!]
  );

  expect(codes(found)).toEqual([UNKNOWN]);
});

test("a newer failed run counts unless it surely stayed out of the worktree", async () => {
  const older = run("older", "bun test", { ...PASSED, cwd: worktree });

  const after = async (sentCommand: string, cwd = staging) => {
    const sent = { sentCommand, cwd };

    const entries = await recordedIn([
      ...older,
      HarnessEvent.ItemUpdated({ turnId: T, item: row("newer", "bun test", sent) }),
      HarnessEvent.ItemCompleted({
        turnId: T,
        item: row("newer", "bun test", { ...sent, ...FAILED }),
      }),
    ]);

    return receipt(entries, "bun test");
  };

  expect(await after("bun test")).toBe("older");
  expect(await after(`cd '${staging}' && bun test`)).toBe("older");
  expect(await after(`cd '${worktree}' && bun test`)).toBe("E-RECEIPT-FAILED");
  expect(await after("cd ../worktree && bun test")).toBe("E-RECEIPT-FAILED");
  expect(await after("cd $TREE && bun test")).toBe(UNKNOWN);
  expect(await after(`bun lint && cd '${worktree}' && bun test`)).toBe(UNKNOWN);
});

test("a failed run recorded without where it ran counts when its text may have led there", async () => {
  const command = `cd '${worktree}' && bun test`;

  const old = (id: string, fields: Partial<Command>) =>
    completed(T, row(id, command, { realCwd: staging, ...fields }));

  const passed = old("older", { ...PASSED, ranOn: { root: worktree, tree: treeId(1) } });

  expect(await receipt([passed], command)).toBe("older");
  expect(await receipt([passed, old("newer", FAILED)], command)).toBe(UNKNOWN);

  const plain = completed(T, row("newer", "bun test", { realCwd: staging, ...FAILED }));
  const inside = completed(T, row("older", "bun test", { realCwd: worktree, ...PASSED }));
  expect(await receipt([inside, plain], "bun test")).toBe("older");
});

test("a Claude Code command shortened in its row counts where it was sent, without its hook", async () => {
  const sent = `cd '${worktree}' && bun test`;
  const events = claudeRun("older", sent, "bun test", { shell: null });
  const entries = await recordedIn(events, "claude");

  expect(events.filter(HarnessEvent.$is("ItemUpdated")).map(({ item }) => item)).toMatchObject([
    { command: "bun test", sentCommand: sent },
  ]);
  expect(entries).toMatchObject([{ item: { ranOn: { root: worktree, tree: treeId(1) } } }]);
  expect(await receipt(entries, sent, "claude")).toBe("older");
});

test("a Claude Code command stopped as it ran isn't passed over for an older pass", async () => {
  const sent = `cd '${worktree}' && bun test`;

  const entries = await recordedIn(
    [
      ...claudeRun("older", sent, "bun test", { shell: staging }),
      ...claudeRun("newer", sent, "bun test", { shell: staging, end: "stopped" }),
    ],
    "claude"
  );

  for (const command of [sent, "bun test"])
    expect(await receipt(entries, command, "claude")).toBe(UNKNOWN);
});

test("a run that completes again keeps where it ran", async () => {
  const command = `cd '${worktree}' && bun test`;
  const again = row("newer", command, { ...FAILED, output: "1 fail" });

  const entries = await recordedIn([
    ...run("older", command, PASSED),
    ...run("newer", command, FAILED),
    HarnessEvent.ItemCompleted({ turnId: T, item: again }),
  ]);

  expect(await receipt(entries, command)).toBe("E-RECEIPT-FAILED");
});

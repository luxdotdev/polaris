import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  AgentSession,
  Attempt,
  AttemptId,
  CheckReceipt,
  CommandId,
  type ConstellationRejected,
  DomainEvent,
  SessionId,
  ToolCallReference,
  Turn,
  TurnId,
  TurnItem,
  Workspace,
} from "@polaris/protocol";
import { Effect, Result, Schema, Struct } from "effect";
import { AT, HOST, WS, claimed } from "../engine/constellation.testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { SessionUpdate } from "../harness/acp/protocol.ts";
import { fxCommandReplay } from "../harness/acp/fxCommandReplay.ts";
import { newTranslator } from "../harness/acp/translate.ts";
import { ClaudeTranslator } from "../harness/claude/translate.ts";
import { toTurnItem } from "../harness/codex/mapping.ts";
import { ThreadItem } from "../harness/codex/protocol.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { weighReceipts } from "./attempts.ts";
import { receiptItem, type ReceiptMatch, workerClaimChecks } from "./claimDraft.ts";
import { recordedChecks } from "./recordedChecks.ts";

const WORKER = SessionId.make("worker");

const TEST_CWD = tmpdir();

/** The Attempt that claims: the second in its session. */
const CURRENT = { id: AttemptId.make("second"), sessionId: WORKER, startedAt: AT };

const lookupReceipt = (store: EventStore["Service"], match: ReceiptMatch, worktree = TEST_CWD) =>
  receiptItem(store, HOST, match, { ...CURRENT, worktree });

const session = (harness: AgentSession["harness"]) =>
  new AgentSession({
    id: WORKER,
    workspaceId: WS,
    harness,
    title: "worker",
    cwd: "/tmp",
    worktreeId: null,
    state: "idle",
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: AT,
    updatedAt: AT,
  });

const turn = (id: string, index: number) =>
  DomainEvent.cases.TurnStarted.make({
    turn: new Turn({
      id: TurnId.make(id),
      sessionId: WORKER,
      index,
      prompt: id,
      attachments: [],
      model: null,
      effort: null,
      status: "working",
      checkpointBefore: null,
      checkpointAfter: null,
      startedAt: AT,
      endedAt: null,
    }),
  });

const ran = (
  turnId: string,
  id: string,
  command: string,
  exitCode: number | null,
  cwd = TEST_CWD
) =>
  DomainEvent.cases.TurnItemCompleted.make({
    sessionId: WORKER,
    turnId: TurnId.make(turnId),
    subagentId: null,
    item: TurnItem.cases.CommandExecution.make({
      id,
      command,
      cwd,
      output: "",
      exitCode,
      status: exitCode === 0 ? "completed" : "failed",
    }),
  });

const seeded = Effect.fnUntraced(function* (
  entries: ReadonlyArray<DomainEvent>,
  harness: AgentSession["harness"]
) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: CommandId.make("seed"),
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: true,
            worktreeRoot: "/tmp/trees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({ session: session(harness) }),
        ...entries,
      ]),
  });

  return store;
});

/** Two runs of `bun test` (last passed) and one failed `bun run lint`. */
const defaultEntries = [
  turn("t1", 0),
  ran("t1", "first", "bun test", 1),
  turn("t2", 1),
  ran("t2", "second", "bun test", 0),
  ran("t2", "lint", "bun run lint", 2),
];

const inStore = <A, E>(
  f: (store: EventStore["Service"]) => Effect.Effect<A, E>,
  entries: ReadonlyArray<DomainEvent> = defaultEntries,
  harness: AgentSession["harness"] = "codex"
) =>
  Effect.runPromise(
    Effect.flatMap(seeded(entries, harness), f).pipe(
      Effect.provide(EventStore.layerSqlite(":memory:"))
    )
  );

const codes = (error: ConstellationRejected) => error.findings.map((f) => f.code);

test("a receipt by command names the newest passing run of it in the worker's own session", async () => {
  const ref = await inStore((store) => lookupReceipt(store, { command: " bun test " }));

  expect(ref).toEqual(
    new ToolCallReference({
      hostId: HOST,
      sessionId: WORKER,
      turnId: TurnId.make("t2"),
      itemId: "second",
    })
  );
});

test("a receipt by item id finds that item; an unknown or failing command is refused by name", async () => {
  const byItem = await inStore((store) => lookupReceipt(store, { itemId: "second" }));
  expect(byItem.turnId).toBe(TurnId.make("t2"));

  const unknown = await inStore((store) =>
    Effect.flip(lookupReceipt(store, { command: "bun run build" }))
  );

  expect(codes(unknown)).toEqual(["E-RECEIPT-UNKNOWN"]);

  const failing = await inStore((store) =>
    Effect.flip(lookupReceipt(store, { command: "bun run lint" }))
  );

  expect(codes(failing)).toEqual(["E-RECEIPT-FAILED"]);
  expect(failing.findings[0]?.message).toContain("exited 2");
});

const FxRun = Schema.Struct({
  command: Schema.String,
  itemId: Schema.String,
  output: Schema.String,
});

const FxBlobs = Schema.Record(Schema.String, Schema.String);

const decodeFxCase = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      ...FxRun.fields,
      blobs: Schema.optional(FxBlobs),
      exitCode: Schema.Int,
      updates: Schema.Array(Schema.Unknown),
    })
  )
);

const fxCases = readFileSync(
  new URL("../harness/acp/testing/fixtures/fx-command-receipts.jsonl", import.meta.url),
  "utf8"
)
  .trim()
  .split("\n")
  .map((line) => decodeFxCase(line));

const readInterleaved = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      updates: Schema.Array(Schema.Unknown),
      blobs: FxBlobs,
      runs: Schema.Array(
        Schema.Struct({ ...FxRun.fields, backgroundTaskId: Schema.String, digest: Schema.String })
      ),
    })
  )
);

const interleaved = readInterleaved(
  readFileSync(
    new URL("../harness/acp/testing/fixtures/fx-interleaved-receipts.json", import.meta.url),
    "utf8"
  )
);

const FX_SESSION = "FixtureFxRun";

const replay = (
  updates: ReadonlyArray<unknown>,
  harness: "fx" | "cursor" = "fx",
  fxHome?: string
) => {
  const turnId = TurnId.make("fx-turn");
  const entries: Array<DomainEvent> = [turn(turnId, 0)];

  const translator = newTranslator(TEST_CWD, {
    harness,
    fxOutput: fxHome === undefined ? undefined : fxCommandReplay(fxHome, FX_SESSION),
    emit: (event) => {
      if (HarnessEvent.$is("ItemCompleted")(event))
        entries.push(
          DomainEvent.cases.TurnItemCompleted.make({
            sessionId: WORKER,
            turnId: event.turnId,
            subagentId: null,
            item: event.item,
          })
        );
    },
    onModeChanged: () => {},
    onConfigOptions: () => {},
  });

  const decodeUpdate = Schema.decodeUnknownSync(SessionUpdate);

  const decodeResult = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown));

  for (const raw of updates) {
    const update = decodeUpdate(raw);

    if (update.sessionUpdate === "tool_call_update" && update.command_result !== undefined)
      translator.update(turnId, {
        ...update,
        command_result: { ...decodeResult(update.command_result), cwd: TEST_CWD },
      });
    else translator.update(turnId, update);
  }

  translator.endTurn(turnId);

  return entries;
};

const replayBlobs = (updates: ReadonlyArray<unknown>, blobs: typeof FxBlobs.Type = {}) => {
  const home = newTempDir("fx-claim-replay-");
  const dir = join(home, "sessions", "v2", FX_SESSION, "blobs");

  try {
    mkdirSync(dir, { recursive: true });

    for (const [digest, bytes] of Object.entries(blobs))
      writeFileSync(join(dir, digest), Buffer.from(bytes, "hex"));

    return replay(updates, "fx", home);
  } finally {
    removeTempDir(home);
  }
};

const readReceipt = Effect.fnUntraced(function* (store: EventStore["Service"], command: string) {
  const ref = yield* lookupReceipt(store, { command });
  const byId = yield* lookupReceipt(store, { itemId: ref.itemId });
  expect(byId).toEqual(ref);
  const model = yield* store.model;
  const checks = yield* recordedChecks(store, HOST, model, [ref]);
  const graph = claimed().graph;
  const attempt = graph.attempts[0]!;
  const receipt = CheckReceipt.cases.Verified.make({ label: "checks", item: ref });
  expect(weighReceipts(graph, attempt, checks, [receipt])).toMatchObject({
    tier: "verified",
    refusals: [],
  });

  return checks[0]?.item;
});

test("interleaved fx background receipts preserve each run's launch, wait and final output", async () => {
  const items = await inStore(
    (store) => Effect.forEach(interleaved.runs, ({ command }) => readReceipt(store, command)),
    replayBlobs(interleaved.updates, interleaved.blobs),
    "fx"
  );

  expect(items).toMatchObject(
    interleaved.runs.map(({ command, itemId, output, backgroundTaskId }) => ({
      id: itemId,
      command,
      output,
      backgroundTaskId,
      exitCode: 0,
    }))
  );
});

test.each(["missing", "corrupt"])(
  "a %s fx replay cannot verify the final slice alone",
  async (kind) => {
    const [first, second] = interleaved.runs;

    if (!first || !second) throw new Error("expected two fx runs");
    const secondBlob = interleaved.blobs[second.digest];

    if (secondBlob === undefined) throw new Error("expected a replay for the second fx run");
    const blobs = { [second.digest]: secondBlob };

    if (kind === "corrupt") blobs[first.digest] = secondBlob;

    const refusal = await inStore(
      Effect.fnUntraced(function* (store) {
        yield* readReceipt(store, second.command);

        return yield* Effect.flip(lookupReceipt(store, { command: first.command }));
      }),
      replayBlobs(interleaved.updates, blobs),
      "fx"
    );

    expect(codes(refusal)).toEqual(["E-RECEIPT-UNKNOWN"]);
  }
);

test.each(fxCases.filter(({ exitCode }) => exitCode === 0))(
  "$name resolves to the recorded output and stays Verified",
  async ({ command, itemId, output, updates, blobs }) => {
    const item = await inStore(
      (store) => readReceipt(store, command),
      replayBlobs(updates, blobs),
      "fx"
    );

    expect(item).toMatchObject({ id: itemId, command, cwd: TEST_CWD, exitCode: 0 });
    expect(TurnItem.guards.CommandExecution(item) ? item.output : null).toContain(output);
  }
);

test.each(fxCases.filter(({ exitCode }) => exitCode !== 0))(
  "$name is refused as failed rather than unknown",
  async ({ command, exitCode, updates, blobs }) => {
    const refusal = await inStore(
      (store) => Effect.flip(lookupReceipt(store, { command })),
      replayBlobs(updates, blobs),
      "fx"
    );

    expect(codes(refusal)).toEqual(["E-RECEIPT-FAILED"]);
    expect(refusal.findings[0]?.message).toContain(`exited ${exitCode}`);
  }
);

const redirected = fxCases[0]!;

const nextFxRun = (run: ReturnType<typeof decodeFxCase>) => {
  const decodeUpdate = Schema.decodeUnknownSync(SessionUpdate);
  const decodeResult = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown));

  return run.updates.map((raw) => {
    const update = decodeUpdate(raw);

    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")
      return raw;
    const toolCallId = `${update.toolCallId}-retry`;

    if (update.toolCallId !== run.itemId) return { ...update, toolCallId };

    if (update.sessionUpdate === "tool_call")
      return { ...update, toolCallId, rawInput: { action: "interact", session_id: "shell-retry" } };

    return {
      ...update,
      toolCallId,
      command_result: {
        ...decodeResult(update.command_result),
        output_file: `fx-command-replay-000000000000-${"0".repeat(64)}.bin`,
      },
    };
  });
};

test("an unavailable newest fx replay does not verify an earlier run of the same command", async () => {
  const entries = replayBlobs([...redirected.updates, ...nextFxRun(redirected)], redirected.blobs);

  const result = await inStore(
    Effect.fnUntraced(function* (store) {
      const older = yield* lookupReceipt(store, { itemId: redirected.itemId });
      const newestId = `${redirected.itemId}-retry`;

      const byCommand = yield* Effect.result(lookupReceipt(store, { command: redirected.command }));

      const newest = yield* Effect.flip(lookupReceipt(store, { itemId: newestId }));

      return { older, byCommand, newest };
    }),
    entries,
    "fx"
  );

  expect(result.older.itemId).toBe(redirected.itemId);
  expect(codes(result.newest)).toEqual(["E-RECEIPT-UNKNOWN"]);
  expect(
    Result.match(result.byCommand, {
      onFailure: codes,
      onSuccess: (ref) => [ref.itemId],
    })
  ).toEqual(["E-RECEIPT-UNKNOWN"]);
});

test("a newer unfinished fx run leaves the previous completed receipt available", async () => {
  const entries = replayBlobs(
    [
      ...redirected.updates,
      ...nextFxRun(redirected).slice(0, -1),
      {
        sessionUpdate: "tool_call_update",
        toolCallId: `${redirected.itemId}-retry`,
        status: "completed",
      },
    ],
    redirected.blobs
  );

  const item = await inStore((store) => readReceipt(store, redirected.command), entries, "fx");

  expect(item?.id).toBe(redirected.itemId);
});

test.each([
  ["a background launch without the finished result", "fx", redirected.updates.slice(0, -1)],
  ["the fx extension on another ACP Harness", "cursor", redirected.updates],
] as const)("a receipt still refuses %s", async (_name, harness, updates) => {
  const refusal = await inStore(
    (store) => Effect.flip(lookupReceipt(store, { command: redirected.command })),
    replay(updates, harness),
    harness
  );

  expect(codes(refusal)).toEqual(["E-RECEIPT-UNKNOWN"]);
});

const foreground = fxCases.find(({ name }) => name.includes("foreground"))!;

test.each([
  ["timed out", "completed", { timed_out: true, exit_code: null }],
  ["was killed", "failed", { signal: "SIGKILL", exit_code: 137 }],
  ["finished without an exit code", "completed", { exit_code: null }],
] as const)(
  "the newest foreground fx run that %s shadows an older pass",
  async (_, status, end) => {
    const decode = Schema.decodeUnknownSync(SessionUpdate);

    const updates = foreground.updates.map((raw) => {
      const update = decode(raw);

      if (update.sessionUpdate === "tool_call") return { ...update, toolCallId: "newest" };

      if (update.sessionUpdate === "tool_call_update") {
        const result = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown))(
          update.command_result
        );

        return { ...update, toolCallId: "newest", status, command_result: { ...result, ...end } };
      }

      return raw;
    });

    const lookup = await inStore(
      (store) => Effect.result(lookupReceipt(store, { command: foreground.command })),
      replay([...foreground.updates, ...updates]),
      "fx"
    );

    expect(Result.match(lookup, { onFailure: codes, onSuccess: (ref) => [ref.itemId] })).toEqual([
      "E-RECEIPT-UNKNOWN",
    ]);
  }
);

test.each([
  ["failed with no result", "failed", null],
  ["failed with an unreadable result", "failed", { signal: 9 }],
  ["completed with an unreadable result", "completed", { signal: 9 }],
] as const)("the newest fx run that %s shadows an older pass (V-91)", async (_, status, end) => {
  const decode = Schema.decodeUnknownSync(SessionUpdate);
  const decodeRecord = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown));

  const newest = foreground.updates.map((raw) => {
    const update = decode(raw);

    if (update.sessionUpdate === "tool_call") return { ...update, toolCallId: "newest" };

    if (update.sessionUpdate !== "tool_call_update") return raw;
    const { command_result, ...rest } = update;

    return {
      ...rest,
      toolCallId: "newest",
      status,
      ...(end !== null && { command_result: { ...decodeRecord(command_result), ...end } }),
    };
  });

  const lookup = await inStore(
    (store) => Effect.result(lookupReceipt(store, { command: foreground.command })),
    replay([...foreground.updates, ...newest]),
    "fx"
  );

  expect(Result.match(lookup, { onFailure: codes, onSuccess: (ref) => [ref.itemId] })).toEqual([
    "E-RECEIPT-UNKNOWN",
  ]);
});

test("an ambiguous terminal fx item stored before completion markers still shadows a pass", async () => {
  const lookup = await inStore(
    (store) => Effect.result(lookupReceipt(store, { command: "bun test" })),
    [
      turn("t1", 0),
      ran("t1", "pass", "bun test", 0),
      turn("t2", 1),
      ran("t2", "retry", "bun test", null),
    ],
    "fx"
  );

  expect(Result.match(lookup, { onFailure: codes, onSuccess: (ref) => [ref.itemId] })).toEqual([
    "E-RECEIPT-UNKNOWN",
  ]);
});

test("a Claim receipt checks the recorded cwd for both command lookup and explicit items", async () => {
  const dir = newTempDir("claim-receipt-cwd-");

  try {
    const worktree = join(dir, "worker");
    const adjacent = join(dir, "worker-other");
    const child = join(worktree, "pkg");
    const escape = join(worktree, "linked");
    mkdirSync(child, { recursive: true });
    mkdirSync(adjacent);
    symlinkSync(adjacent, escape, "junction");
    const attempt = Attempt.make(Struct.assign(claimed().graph.attempts[0]!, { worktree }));

    const entries = [
      turn("t1", 0),
      ran("t1", "inside", "bun test", 0, child),
      ran("t1", "adjacent", "bun test", 0, adjacent),
      ran("t1", "linked", "bun test", 0, escape),
      ran("t1", "external", "bun run lint", 0, adjacent),
    ];

    const result = await inStore(
      Effect.fnUntraced(function* (store) {
        const inside = yield* lookupReceipt(store, { command: "bun test" }, worktree);

        const external = yield* Effect.flip(
          lookupReceipt(store, { command: "bun run lint" }, worktree)
        );

        const byId = yield* Effect.flip(lookupReceipt(store, { itemId: "linked" }, worktree));

        const explicit = yield* Effect.flip(
          workerClaimChecks(store, attempt, [
            CheckReceipt.cases.Verified.make({
              label: "tests",
              item: new ToolCallReference({
                hostId: HOST,
                sessionId: WORKER,
                turnId: TurnId.make("t1"),
                itemId: "adjacent",
              }),
            }),
          ])
        );

        const checks = yield* workerClaimChecks(store, attempt, [
          CheckReceipt.cases.Verified.make({ label: "tests", item: inside }),
        ]);

        return { inside, external, byId, explicit, checks };
      }),
      entries
    );

    expect(result.inside.itemId).toBe("inside");
    expect(result.checks.map((check) => check.item.id)).toEqual(["inside"]);

    for (const error of [result.external, result.byId, result.explicit])
      expect(codes(error)).toEqual(["E-RECEIPT-UNKNOWN"]);
  } finally {
    removeTempDir(dir);
  }
});

const verified = (turnId: string, itemId: string, label = "tests") =>
  CheckReceipt.cases.Verified.make({
    label,
    item: new ToolCallReference({
      hostId: HOST,
      sessionId: WORKER,
      turnId: TurnId.make(turnId),
      itemId,
    }),
  });

test("a pass from before the Attempt was sent back verifies nothing on the next one (V-93)", async () => {
  const attempt = Attempt.make(
    Struct.assign(claimed().graph.attempts[0]!, { ...CURRENT, hostId: HOST, worktree: TEST_CWD })
  );

  const result = await inStore(
    Effect.fnUntraced(function* (store) {
      let owner = AttemptId.make("first");
      store.setTurnAttemptSource?.(() => owner);

      const commit = (...events: ReadonlyArray<DomainEvent>) =>
        store.commit({ commandId: null, decide: () => Effect.succeed(events) });

      yield* commit(turn("t1", 0), ran("t1", "stale", "bun test", 0));
      owner = CURRENT.id;
      yield* commit(turn("t2", 1), ran("t2", "lint", "bun run lint", 0));

      const stale = yield* Effect.flip(lookupReceipt(store, { command: "bun test" }));
      const byId = yield* Effect.flip(workerClaimChecks(store, attempt, [verified("t1", "stale")]));
      const own = yield* workerClaimChecks(store, attempt, [verified("t2", "lint")]);
      yield* commit(ran("t2", "again", "bun test", 0));

      return { stale, byId, own, rerun: yield* lookupReceipt(store, { command: "bun test" }) };
    }),
    []
  );

  expect(codes(result.stale)).toEqual(["E-RECEIPT-UNKNOWN"]);
  expect(codes(result.byId)).toEqual(["E-RECEIPT-UNKNOWN"]);
  expect(result.own.map((check) => check.item.id)).toEqual(["lint"]);
  expect(result.rerun.itemId).toBe("again");
});

test("a Turn from before Attempts were stamped counts from the Attempt's start (V-93)", async () => {
  const find = (startedAt: string) =>
    inStore((store) =>
      Effect.result(
        receiptItem(
          store,
          HOST,
          { command: "bun test" },
          { ...CURRENT, startedAt, worktree: TEST_CWD }
        )
      )
    );

  expect(Result.isSuccess(await find(AT))).toBe(true);
  expect(Result.isFailure(await find("2026-10-01T00:00:01.000Z"))).toBe(true);
});

const ranIn = (id: string, exitCode: number, realCwd: string | null, cwd = TEST_CWD) =>
  completed(
    TurnId.make("t1"),
    TurnItem.cases.CommandExecution.make({
      id,
      command: "bun test",
      cwd,
      realCwd,
      output: "",
      exitCode,
      status: exitCode === 0 ? "completed" : "failed",
    })
  );

test("a run elsewhere stays elsewhere when its path is later linked into the worktree (V-87)", async () => {
  const dir = newTempDir("claim-receipt-swap-");

  try {
    const worktree = join(dir, "worker");
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(worktree);
    symlinkSync(worktree, elsewhere, "junction");

    const refused = await inStore(
      (store) => Effect.flip(lookupReceipt(store, { command: "bun test" }, worktree)),
      [turn("t1", 0), ranIn("swapped", 0, `${realpathSync.native(dir)}/elsewhere`, elsewhere)]
    );

    expect(codes(refused)).toEqual(["E-RECEIPT-UNKNOWN"]);
  } finally {
    removeTempDir(dir);
  }
});

test.each([
  ["whose directory the Daemon couldn't resolve", null],
  ["from an older log in a directory since deleted", undefined],
])("a newer failed run %s is not passed over for an older pass (V-87)", async (_, realCwd) => {
  const newer =
    realCwd === undefined
      ? ran("t1", "newer", "bun test", 1, join(TEST_CWD, "claim-receipt-gone"))
      : ranIn("newer", 1, realCwd);

  const refused = await inStore(
    (store) => Effect.flip(lookupReceipt(store, { command: "bun test" })),
    [turn("t1", 0), ran("t1", "older", "bun test", 0), newer]
  );

  expect(codes(refused)).toEqual(["E-RECEIPT-UNKNOWN"]);
});

const completed = (turnId: TurnId, item: TurnItem) =>
  DomainEvent.cases.TurnItemCompleted.make({
    sessionId: WORKER,
    turnId,
    subagentId: null,
    item,
  });

/**
 * One Bash call as Claude Code 2.1.355 gives it to the SDK: its input streams as `sent` in small
 * chunks, its `tool_use` comes before that block stops and says `reported`.
 */
const claudeRun = (id: string, sent: string, reported: string, failed = false) => {
  const turnId = TurnId.make("t1");
  const translator = new ClaudeTranslator(TEST_CWD);
  translator.beginTurn(turnId);
  const tool = { type: "tool_use", id, name: "Bash" };
  const chunks = JSON.stringify({ command: sent, description: "probe" }).match(/.{1,7}/gs) ?? [];

  const stream = <Event>(event: Event) => ({
    type: "stream_event",
    parent_tool_use_id: null,
    event,
  });

  const frames = [
    stream({ type: "message_start", message: { id: "m1" } }),
    stream({ type: "content_block_start", index: 0, content_block: { ...tool, input: {} } }),
    ...chunks.map((partial_json) =>
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json },
      })
    ),
    {
      type: "assistant",
      parent_tool_use_id: null,
      message: { id: "m1", content: [{ ...tool, input: { command: reported } }] },
    },
    stream({ type: "content_block_stop", index: 0 }),
    {
      type: "user",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content: "ok", is_error: failed }],
      },
      tool_use_result: { stdout: "ok", stderr: "", interrupted: false },
    },
  ];

  return frames.flatMap((raw) => {
    // SAFETY: every frame above is in the SDK's wire shape.
    const message = JSON.parse(JSON.stringify(raw)) as SDKMessage;

    return translator
      .onMessage(message)
      .flatMap((event) =>
        HarnessEvent.$is("ItemCompleted")(event) ? [completed(turnId, event.item)] : []
      );
  });
};

describe("a receipt names the command as the worker sent it", () => {
  test("Claude Code reported it without its `cd` to the directory it was in", async () => {
    const sent = `cd ${TEST_CWD} && bun run lint`;
    const entries = [turn("t1", 0), ...claudeRun("lint", sent, "bun run lint")];

    const items = await inStore(
      (store) => Effect.forEach([sent, "bun run lint"], (command) => readReceipt(store, command)),
      entries,
      "claude"
    );

    expect(items).toMatchObject([
      { id: "lint", command: "bun run lint" },
      { id: "lint", command: "bun run lint" },
    ]);
  });

  test.each([
    ["another directory", `cd ${TEST_CWD} && bun run lint`, `cd /elsewhere && bun run lint`],
    ["a call sent without a `cd`", "bun run lint", `cd ${TEST_CWD} && bun run lint`],
    ["more than a dropped `cd`", `git add -A && bun run lint`, `git add -A && bun run lint`],
  ])("but not one that names %s", async (_, sent, named) => {
    const refusal = await inStore(
      (store) => Effect.flip(lookupReceipt(store, { command: named })),
      [turn("t1", 0), ...claudeRun("lint", sent, "bun run lint")],
      "claude"
    );

    expect(codes(refusal)).toEqual(["E-RECEIPT-UNKNOWN"]);
  });

  test("a newer failed run sent the same way shadows an older pass", async () => {
    const sent = `cd ${TEST_CWD} && bun run lint`;

    const refusal = await inStore(
      (store) => Effect.flip(lookupReceipt(store, { command: sent })),
      [
        turn("t1", 0),
        ...claudeRun("pass", sent, "bun run lint"),
        ...claudeRun("fail", sent, "bun run lint", true),
      ],
      "claude"
    );

    expect(codes(refusal)).toEqual(["E-RECEIPT-UNKNOWN"]);
  });

  test.each([
    ["single quotes", "git status --porcelain", `/bin/zsh -lc 'git status --porcelain'`],
    [
      "double quotes",
      `git log --format='%h' && echo "$HOME"`,
      `/bin/zsh -lc "git log --format='%h' && echo \\"\\$HOME\\""`,
    ],
  ])("Codex wrapped it in the user's shell, in %s", async (_, sent, recorded) => {
    const item = toTurnItem(
      Schema.decodeUnknownSync(ThreadItem)({
        type: "commandExecution",
        id: "wrapped",
        command: recorded,
        cwd: TEST_CWD,
        status: "completed",
        aggregatedOutput: "",
        exitCode: 0,
      })
    )!;

    const found = await inStore(
      (store) => readReceipt(store, sent),
      [turn("t1", 0), completed(TurnId.make("t1"), item)]
    );

    expect(found).toMatchObject({ id: "wrapped", command: recorded });
  });
});

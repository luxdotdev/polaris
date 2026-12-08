import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  AgentSession,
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
import { Effect, Schema } from "effect";
import { AT, HOST, WS, claimed } from "../engine/constellation.testing.ts";
import { gitText } from "../git/git.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { SessionUpdate } from "../harness/acp/protocol.ts";
import { newTranslator } from "../harness/acp/translate.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { weighReceipts } from "./attempts.ts";
import { claimCommits, receiptItem } from "./claimDraft.ts";
import { recordedChecks } from "./recordedChecks.ts";

const WORKER = SessionId.make("worker");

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

const ran = (turnId: string, id: string, command: string, exitCode: number) =>
  DomainEvent.cases.TurnItemCompleted.make({
    sessionId: WORKER,
    turnId: TurnId.make(turnId),
    subagentId: null,
    item: TurnItem.cases.CommandExecution.make({
      id,
      command,
      cwd: "/tmp",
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
  const ref = await inStore((store) => receiptItem(store, HOST, WORKER, { command: " bun test " }));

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
  const byItem = await inStore((store) => receiptItem(store, HOST, WORKER, { itemId: "second" }));
  expect(byItem.turnId).toBe(TurnId.make("t2"));

  const unknown = await inStore((store) =>
    Effect.flip(receiptItem(store, HOST, WORKER, { command: "bun run build" }))
  );

  expect(codes(unknown)).toEqual(["E-RECEIPT-UNKNOWN"]);

  const failing = await inStore((store) =>
    Effect.flip(receiptItem(store, HOST, WORKER, { command: "bun run lint" }))
  );

  expect(codes(failing)).toEqual(["E-RECEIPT-FAILED"]);
  expect(failing.findings[0]?.message).toContain("exited 2");
});

const decodeFxCase = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      command: Schema.String,
      itemId: Schema.String,
      output: Schema.String,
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

const replay = (updates: ReadonlyArray<unknown>, harness: "fx" | "cursor" = "fx") => {
  const turnId = TurnId.make("fx-turn");
  const entries: Array<DomainEvent> = [turn(turnId, 0)];

  const translator = newTranslator("/session-cwd", {
    harness,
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

  for (const update of updates) translator.update(turnId, decodeUpdate(update));
  translator.endTurn(turnId);

  return entries;
};

test.each(fxCases.filter(({ exitCode }) => exitCode === 0))(
  "$name resolves to the recorded output and stays Verified",
  async ({ command, itemId, output, updates }) => {
    const { ref, checks } = await inStore(
      Effect.fnUntraced(function* (store) {
        const ref = yield* receiptItem(store, HOST, WORKER, { command });
        const byId = yield* receiptItem(store, HOST, WORKER, { itemId });
        expect(byId).toEqual(ref);
        const model = yield* store.model;
        const checks = yield* recordedChecks(store, HOST, model, [ref]);

        return { ref, checks };
      }),
      replay(updates),
      "fx"
    );

    expect(ref.itemId).toBe(itemId);
    expect(checks[0]?.item).toMatchObject({ command, cwd: "/fixture/repo", exitCode: 0 });
    const item = checks[0]?.item;
    expect(TurnItem.guards.CommandExecution(item) ? item.output : null).toContain(output);
    const graph = claimed().graph;
    const attempt = graph.attempts[0]!;
    const receipt = CheckReceipt.cases.Verified.make({ label: "checks", item: ref });
    expect(weighReceipts(graph, attempt, checks, [receipt])).toMatchObject({
      tier: "verified",
      refusals: [],
    });
  }
);

test.each(fxCases.filter(({ exitCode }) => exitCode !== 0))(
  "$name is refused as failed rather than unknown",
  async ({ command, exitCode, updates }) => {
    const refusal = await inStore(
      (store) => Effect.flip(receiptItem(store, HOST, WORKER, { command })),
      replay(updates),
      "fx"
    );

    expect(codes(refusal)).toEqual(["E-RECEIPT-FAILED"]);
    expect(refusal.findings[0]?.message).toContain(`exited ${exitCode}`);
  }
);

const redirected = fxCases[0]!;

test.each([
  ["a background launch without the finished result", "fx", redirected.updates.slice(0, -1)],
  ["the fx extension on another ACP Harness", "cursor", redirected.updates],
] as const)("a receipt still refuses %s", async (_name, harness, updates) => {
  const refusal = await inStore(
    (store) => Effect.flip(receiptItem(store, HOST, WORKER, { command: redirected.command })),
    replay(updates, harness),
    harness
  );

  expect(codes(refusal)).toEqual(["E-RECEIPT-UNKNOWN"]);
});

test("a claim's commits are the ones on head its base lacks, oldest first", async () => {
  const dir = newTempDir("claim-commits-");

  try {
    const git = (...args: Array<string>) => gitText(dir, args);

    const commit = (subject: string) =>
      git("commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", subject);

    await git("init", "-q", "-b", "main");
    await git("config", "user.email", "worker@example.com");
    await git("config", "user.name", "Worker");
    await commit("base");
    const base = await git("rev-parse", "HEAD");
    await commit("one (ENG-1)");
    await commit("two (ENG-1)");
    const head = await git("rev-parse", "--short", "HEAD");

    const commits = await Effect.runPromise(claimCommits(dir, base, head));

    expect(commits.map((line) => line.replace(/^[0-9a-f]+ /, ""))).toEqual([
      "one (ENG-1)",
      "two (ENG-1)",
    ]);

    const missing = await Effect.runPromise(Effect.flip(claimCommits(dir, base, "deadbeef")));
    expect(codes(missing)).toEqual(["E-CLAIM-COMMITS"]);
  } finally {
    removeTempDir(dir);
  }
});

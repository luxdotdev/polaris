import { expect, test } from "bun:test";
import {
  AgentSession,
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
import { Effect } from "effect";
import { AT, HOST, WS } from "../engine/constellation.testing.ts";
import { gitText } from "../git/git.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { claimCommits, receiptItem } from "./claimDraft.ts";

const WORKER = SessionId.make("worker");

const session = new AgentSession({
  id: WORKER,
  workspaceId: WS,
  harness: "codex",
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

/** A worker that ran `bun test` twice (failing, then passing) and `bun run lint` failing last. */
const seeded = Effect.gen(function* () {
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
        DomainEvent.cases.SessionCreated.make({ session }),
        turn("t1", 0),
        ran("t1", "first", "bun test", 1),
        turn("t2", 1),
        ran("t2", "second", "bun test", 0),
        ran("t2", "lint", "bun run lint", 2),
      ]),
  });

  return store;
});

const inStore = <A, E>(f: (store: EventStore["Service"]) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.flatMap(seeded, f).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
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

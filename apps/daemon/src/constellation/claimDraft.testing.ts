/** A worker's session in an in-memory store, with the commands its Harness recorded. */
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  AgentSession,
  AttemptId,
  CommandId,
  type ConstellationRejected,
  DomainEvent,
  SessionId,
  Turn,
  TurnId,
  type TurnItem,
  Workspace,
} from "@polaris/protocol";
import { Effect } from "effect";
import { CommandPlaces } from "../engine/commandPlaces.ts";
import { AT, HOST, WS } from "../engine/constellation.testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { ClaudeTranslator } from "../harness/claude/translate.ts";
import { EventStore } from "../store/EventStore.ts";
import { receiptItem, type ReceiptMatch } from "./claimDraft.ts";

export const WORKER = SessionId.make("worker");

export const TEST_CWD = tmpdir();

/** The Attempt that claims: the second in its session. */
export const CURRENT = { id: AttemptId.make("second"), sessionId: WORKER, startedAt: AT };

export const lookupReceipt = (
  store: EventStore["Service"],
  match: ReceiptMatch,
  worktree = TEST_CWD
) => receiptItem(store, HOST, match, { ...CURRENT, worktree });

export const session = (harness: AgentSession["harness"]) =>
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

export const turn = (id: string, index: number) =>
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

export const seeded = Effect.fnUntraced(function* (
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

export const withEntries = <A, E>(
  f: (store: EventStore["Service"]) => Effect.Effect<A, E>,
  entries: ReadonlyArray<DomainEvent>,
  harness: AgentSession["harness"] = "codex"
) =>
  Effect.runPromise(
    Effect.flatMap(seeded(entries, harness), f).pipe(
      Effect.provide(EventStore.layerSqlite(":memory:"))
    )
  );

export const codes = (error: ConstellationRejected) => error.findings.map((f) => f.code);

export const completed = (turnId: TurnId, item: TurnItem) =>
  DomainEvent.cases.TurnItemCompleted.make({
    sessionId: WORKER,
    turnId,
    subagentId: null,
    item,
  });

/** What the Daemon records of a Harness's events, each command with the directory it was sent to. */
export const recorded = async (events: ReadonlyArray<HarnessEvent>) => {
  const places = new CommandPlaces();
  const entries: Array<DomainEvent> = [];

  for (const event of events) {
    if (!HarnessEvent.$is("ItemUpdated")(event) && !HarnessEvent.$is("ItemCompleted")(event))
      continue;
    const item = await Effect.runPromise(places.located(WORKER, event.item));

    if (HarnessEvent.$is("ItemCompleted")(event)) entries.push(completed(event.turnId, item));
  }

  return entries;
};

/**
 * One Bash call as Claude Code 2.1.355 gives it to the SDK: its input streams as `sent` in small
 * chunks, its `tool_use` comes before that block stops and says `reported`. `shell` is where its
 * hook says the shell is, null when the hook never comes; `stopped` is a Turn interrupted there.
 */
export const claudeRun = (
  id: string,
  sent: string,
  reported: string,
  {
    end = "passed",
    shell = TEST_CWD,
  }: { readonly end?: "passed" | "failed" | "stopped"; readonly shell?: string | null } = {}
) => {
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
    "hook" as const,
    {
      type: "user",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: id, content: "ok", is_error: end === "failed" },
        ],
      },
      tool_use_result: { stdout: "ok", stderr: "", interrupted: false },
    },
  ];

  return frames.flatMap((raw) => {
    if (raw === "hook")
      return shell === null
        ? []
        : translator.onCommandStart(id, { cwd: shell, realCwd: realpathSync(shell) });

    if (raw.type === "user" && end === "stopped")
      return translator.closeOpenTools(turnId, "declined");

    // SAFETY: every frame above is in the SDK's wire shape.
    const message = JSON.parse(JSON.stringify(raw)) as SDKMessage;

    return translator.onMessage(message);
  });
};

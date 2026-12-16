/**
 * V-358 (ADR 0146): `vulnerability_dismiss` must be observed at the top level of the Lead's own
 * Turn; Harness Subagents and Harnesses that cannot distinguish them are refused (`E-LEAD-ONLY`).
 */
import { describe, expect, test } from "bun:test";
import {
  AgentSession,
  DomainEvent,
  type HarnessKind,
  SessionId,
  SubagentId,
  Turn,
  TurnId,
  TurnItem,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Result, type Schema } from "effect";
import { EventStore } from "../store/EventStore.ts";
import {
  type LeadDismissCall,
  leadDismissVerifier,
  refuseUnobservedLeadDismiss,
} from "./leadDismissCall.ts";
import type { Progress } from "./runtime.ts";

const WS = WorkspaceId.make("ws-1");

const LEAD = SessionId.make("lead-1");

const TURN = TurnId.make("turn-1");

const AT = "2026-04-20T00:00:00.000Z";

const ARGS = { id: "V-1", reason: "false-positive", note: "Checked the code." };

const toolItem = (
  id: string,
  input: Schema.Json = ARGS,
  server = "polaris",
  tool = "vulnerability_dismiss"
) =>
  TurnItem.cases.ToolCall.make({
    id,
    name: `${server}.${tool}`,
    kind: "mcp",
    mcp: { server, tool },
    input,
    output: null,
    status: "running",
  });

const setup = (
  harness: HarnessKind,
  options: { readonly working?: boolean; readonly cursor?: string | null } = {}
) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const working = options.working ?? true;
    const cursor = options.cursor ?? null;

    yield* store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.SessionCreated.make({
            session: new AgentSession({
              id: LEAD,
              workspaceId: WS,
              worktreeId: null,
              cwd: "/code/ws",
              harness,
              model: null,
              effort: null,
              permissionMode: "supervised",
              state: working ? "working" : "idle",
              title: LEAD,
              parentSessionId: null,
              forkedFromTurnId: null,
              harnessCursor: cursor,
              turnCount: 0,
              contextUsage: null,
              lastError: null,
              createdAt: AT,
              updatedAt: AT,
            }),
          }),
          ...(working
            ? [
                DomainEvent.cases.TurnStarted.make({
                  turn: new Turn({
                    id: TURN,
                    sessionId: LEAD,
                    index: 0,
                    prompt: "Review",
                    attachments: [],
                    model: null,
                    effort: null,
                    status: "working",
                    checkpointBefore: null,
                    checkpointAfter: null,
                    startedAt: AT,
                    endedAt: null,
                  }),
                  actor: null,
                }),
              ]
            : []),
        ]),
    });

    const progress = new Map<SessionId, Map<string, Progress>>();
    const verify = leadDismissVerifier({ store, progress }, { stepMs: 1, steps: 2 });

    const put = (item: TurnItem, subagentId: SubagentId | null = null, turnId: TurnId = TURN) => {
      const map = progress.get(LEAD) ?? new Map<string, Progress>();

      map.set(item.id, { turnId, subagentId, item });
      progress.set(LEAD, map);
    };

    const run = (call: LeadDismissCall) => Effect.result(verify(LEAD, call));

    return { put, run };
  });

const withStore = <A>(effect: Effect.Effect<A, unknown, EventStore>) =>
  Effect.runPromise(effect.pipe(Effect.provide(EventStore.layerSqlite(":memory:"))));

const expectRefused = (
  result: Result.Result<void, { readonly code: string; readonly message: string }>,
  contains?: string
) => {
  expect(Result.isFailure(result)).toBe(true);

  if (Result.isFailure(result)) {
    expect(result.failure.code).toBe("E-LEAD-ONLY");

    if (contains !== undefined) expect(result.failure.message).toContain(contains);
  }
};

describe("Claude Code (claudecode/toolUseId + parent_tool_use_id progress)", () => {
  test("accepts a top-level call in the active Turn, and refuses a second use of the same id", () =>
    withStore(
      Effect.gen(function* () {
        const { put, run } = yield* setup("claude");

        put(toolItem("toolu_top", ARGS, "polaris_1"), null);

        expect(
          Result.isSuccess(yield* run({ id: "toolu_top", arguments: ARGS, caller: null }))
        ).toBe(true);

        expectRefused(yield* run({ id: "toolu_top", arguments: ARGS, caller: null }));
      })
    ));

  test("refuses a Claude Code Subagent call (non-null subagentId) with E-LEAD-ONLY", () =>
    withStore(
      Effect.gen(function* () {
        const { put, run } = yield* setup("claude");

        put(toolItem("toolu_sub"), SubagentId.make("toolu_agent_1"));

        expectRefused(yield* run({ id: "toolu_sub", arguments: ARGS, caller: null }), "Subagent");
      })
    ));

  test("fails closed when the tool-use id is missing, unobserved, or from another server", () =>
    withStore(
      Effect.gen(function* () {
        const { put, run } = yield* setup("claude");

        put(toolItem("toolu_other_server", ARGS, "evil"), null);

        for (const call of [
          { id: null, arguments: ARGS, caller: null },
          { id: "toolu_missing", arguments: ARGS, caller: null },
          { id: "toolu_other_server", arguments: ARGS, caller: null },
        ])
          expectRefused(yield* run(call));
      })
    ));
});

describe("OpenCode (ai.opencode/sessionID vs harnessCursor)", () => {
  test("accepts when the calling session id matches the Lead's own OpenCode session", () =>
    withStore(
      Effect.gen(function* () {
        const { run } = yield* setup("opencode", { cursor: "oc-main" });

        expect(Result.isSuccess(yield* run({ id: null, arguments: ARGS, caller: "oc-main" }))).toBe(
          true
        );
      })
    ));

  test("refuses an OpenCode Subagent child session and fails closed when unobserved", () =>
    withStore(
      Effect.gen(function* () {
        const { run } = yield* setup("opencode", { cursor: "oc-main" });

        expectRefused(
          yield* run({ id: null, arguments: ARGS, caller: "oc-subagent-2" }),
          "Subagent"
        );
        expectRefused(yield* run({ id: null, arguments: ARGS, caller: null }));
      })
    ));
});

describe("Codex (parent thread mcpToolCall vs Subagent thread and code-mode exec)", () => {
  test("accepts a top-level mcpToolCall matching canonical arguments, reserving it 1-to-1", () =>
    withStore(
      Effect.gen(function* () {
        const { put, run } = yield* setup("codex");

        put(
          toolItem("codex_1", { note: "Checked the code.", id: "V-1", reason: "false-positive" })
        );

        expect(Result.isSuccess(yield* run({ id: null, arguments: ARGS, caller: null }))).toBe(
          true
        );
        expectRefused(yield* run({ id: null, arguments: ARGS, caller: null }));
      })
    ));

  test("refuses a Codex Subagent thread call and fails closed on unobserved code-mode exec calls", () =>
    withStore(
      Effect.gen(function* () {
        const { put, run } = yield* setup("codex");

        // No mcpToolCall item (e.g., code-mode exec hitting the MCP URL directly).
        expectRefused(yield* run({ id: null, arguments: ARGS, caller: null }));

        // Subagent thread item.
        put(toolItem("codex_sub", ARGS), SubagentId.make("thread-sub-1"));
        expectRefused(yield* run({ id: null, arguments: ARGS, caller: null }), "Subagent");
      })
    ));
});

test.each(["antigravity", "fx", "cursor", "copilot", "muse", "bench"] as const)(
  "Harness %s cannot prove top-level origin and fails closed with E-LEAD-ONLY",
  (harness) =>
    withStore(
      Effect.gen(function* () {
        const { put, run } = yield* setup(harness);

        put(toolItem("acp_1", ARGS), null);
        expectRefused(yield* run({ id: "acp_1", arguments: ARGS, caller: null }), harness);
      })
    )
);

test("refuseUnobservedLeadDismiss fails closed when no Engine runtime is wired", async () => {
  expectRefused(
    await Effect.runPromise(
      Effect.result(
        refuseUnobservedLeadDismiss(LEAD, { id: "toolu_1", arguments: ARGS, caller: null })
      )
    )
  );
});

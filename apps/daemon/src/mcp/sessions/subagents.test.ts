import { expect, test } from "bun:test";
import {
  ApprovalDecision,
  Command,
  ConstellationId,
  HostStreamItem,
  PlanLimit,
  SessionId,
  SessionPlacement,
  TurnItem,
  TurnTrigger,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, Fiber, Option, Schema, Stream } from "effect";
import antigravityCall from "../../cli/mcpGateway/testing/antigravity-1.5.27-call.json";
import { runTool } from "../../cli/mcpGateway/tools.ts";
import { arrayOf, isObject, type Json, stringOf } from "../../cli/mcpWire.ts";
import { Engine } from "../../engine/Engine.ts";
import { cid, waitFor } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { ToolCallFields } from "../../harness/acp/protocol.ts";
import { toolCallItem } from "../../harness/acp/translate.ts";
import { EventStore } from "../../store/EventStore.ts";
import { workingTurn } from "../../store/model.ts";
import { McpBinding } from "../binding.ts";
import { McpTokens } from "../tokens.ts";
import {
  call,
  connect,
  dispatch,
  neon,
  parent,
  recordForegroundResult,
  setup,
  sol,
  started,
  task,
  text,
  recordParentItem,
} from "./subagents.testing.ts";

const plain = (sessionId: SessionId, workspaceId: WorkspaceId) =>
  McpBinding.cases.Plain.make({
    sessionId,
    workspaceId,
    constellationId: ConstellationId.make("stale"),
  });

test("MCP fans out without a Grant or Starter payment, caps permissions, shares the checkout and retries once", () => {
  const { composition, start } = setup({ worktree: true });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity, workspace } = yield* start;
        const engine = yield* Engine;
        yield* engine.setSessionStartLimit(parent, 1);
        const independent = SessionId.make("independent-session");
        yield* engine.dispatch({
          commandId: cid(),
          deviceLabel: "test",
          agentSessionId: parent,
          agentAuthorized: true,
          command: Command.cases.StartSession.make({
            sessionId: independent,
            workspaceId: workspace.id,
            harness: "fx",
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: sol,
            effort: null,
            prompt: "Independent work",
            attachments: [],
          }),
        });
        const startArgs = { start: [task, { ...task, worktree: true }], requestId: "delegate" };
        const first = started((yield* call(client, startArgs)).structuredContent).started;
        expect(first.map(({ name }) => name)).toEqual(["neon", "neon-2"]);
        expect(started((yield* call(client, startArgs)).structuredContent).started).toEqual(first);
        const [one, two] = first;
        const secondId = two!.sessionId;
        yield* antigravity.awaitTurn(() =>
          [one.sessionId, secondId].every(
            (id) => antigravity.latest(id)?.turns[0]?.prompt === task.prompt
          )
        );
        const model = yield* (yield* EventStore).model;
        const own = model.sessions.get(parent);
        expect(model.sessions.get(one.sessionId)?.session).toMatchObject({
          subagent: { name: "neon", parentSessionId: parent, parentTurnId: workingTurn(own!)?.id },
          cwd: own?.session.cwd,
          worktreeId: own?.session.worktreeId,
          permissionMode: "supervised",
          model: neon,
          harness: "antigravity",
          parentSessionId: null,
        });
        expect(antigravity.latest(one.sessionId)?.options.permissionMode).toBe("supervised");
        expect(model.sessions.get(secondId)?.session.cwd).not.toBe(own?.session.cwd);
        expect(own?.pending.size).toBe(0);
        expect(model.sessions.size).toBe(4);
        const sessions = yield* call(client, { scope: "host" }, "sessions");
        expect(text(sessions)).not.toContain(one.sessionId);

        const snapshot = yield* engine
          .subscribeHost(null, { capabilities: ["session.polaris-subagents"] })
          .pipe(Stream.runHead);

        const visible = Option.getOrThrow(snapshot);
        expect(
          HostStreamItem.guards.Snapshot(visible)
            ? visible.sessions.map(({ session }) => session.id).sort()
            : []
        ).toEqual([parent, independent].sort());
      })
    ).pipe(Effect.provide(composition))
  );
});

test("foreground MCP waits without holding the spawn lock and replays the same reply on retry", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const args = {
          start: [{ ...task, name: "foreground" }],
          background: false,
          requestId: "foreground-call",
        };

        const inFlight = yield* call(client, args).pipe(Effect.forkScoped);

        yield* antigravity.awaitTurn(() => antigravity.sessions[0]?.turns.length === 1);
        const harness = antigravity.sessions[0]!;
        const turnId = harness.turns[0]!.turnId;
        expect(inFlight.pollUnsafe()).toBeUndefined();

        const parallel = yield* call(client, { start: [{ ...task, name: "parallel" }] });
        expect(text(parallel)).toContain("Started: parallel.");
        const { sessionId: parallelId } = started(parallel.structuredContent).started[0];
        yield* antigravity.awaitTurn(() => antigravity.latest(parallelId)?.turns.length === 1);
        expect(
          workingTurn((yield* (yield* EventStore).model).sessions.get(parallelId)!)?.status
        ).toBe("working");
        expect(inFlight.pollUnsafe()).toBeUndefined();
        harness.emit(
          HarnessEvent.ItemCompleted({
            turnId,
            item: TurnItem.cases.AssistantMessage.make({ id: "reply", text: "Foreground result" }),
          }),
          HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })
        );
        const result = yield* Fiber.join(inFlight);
        expect(result.isError).toBe(false);
        expect(text(result)).toContain("Finished: foreground.");
        expect(text(result)).toContain("Foreground result");
        const retried = yield* call(client, args);
        expect(retried).toEqual(result);
        const store = yield* EventStore;
        const pending = yield* store.subagentReports.pending(parent);
        expect(pending.map(({ turn }) => turn.id)).toEqual([turnId]);
        expect((yield* store.model).sessions.size).toBe(3);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("a partial foreground batch fits the MCP budget and confirms only on the recorded result", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity, fx } = yield* start;

        const refused = Array.from({ length: 14 }, (_, i) => ({
          ...task,
          name: `refused-${i}`,
          harness: "unregistered-" + "h".repeat(180),
        }));

        const inFlight = yield* call(client, {
          start: [{ ...task, name: "first" }, { ...task, name: "second" }, ...refused],
          background: false,
        }).pipe(Effect.forkScoped);

        yield* antigravity.awaitTurn(
          () =>
            antigravity.sessions.filter(({ turns }) => turns[0]?.prompt === task.prompt).length ===
            2
        );

        for (const child of antigravity.sessions) {
          const turnId = child.turns[0]!.turnId;
          child.emit(
            HarnessEvent.ItemCompleted({
              turnId,
              item: TurnItem.cases.AssistantMessage.make({
                id: `reply-${turnId}`,
                text: "Long reply. ".repeat(3_000),
              }),
            }),
            HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })
          );
        }

        const result = yield* Fiber.join(inFlight);

        const store = yield* EventStore;
        expect(yield* store.subagentReports.pending(parent)).toHaveLength(2);
        const parentHarness = fx.latest(parent)!;

        const output = yield* recordParentItem(
          store,
          parentHarness,
          "foreground-result",
          Effect.sync(() => recordForegroundResult(parentHarness, result, "failed"))
        );

        expect(result.isError).toBe(true);
        expect(output).toContain("Started: first, second.");

        for (const { name } of refused) expect(output).toContain(`E-SUBAGENT-HARNESS: ${name}:`);
        expect(output.match(/^Fix: /gm)).toHaveLength(refused.length);

        for (const child of antigravity.sessions) {
          expect(output).toContain(
            `read_history { session: "${child.options.sessionId}", turn: "${child.turns[0]!.turnId}"`
          );
        }

        expect(output.length).toBeLessThanOrEqual(16_000);
        expect(yield* store.subagentReports.pending(parent)).toEqual([]);
      })
    ).pipe(Effect.provide(composition))
  );
});

const gatewayReply = (body: string, complete: boolean) => {
  const args = {
    calls: [
      { tool: "polaris.status" },
      { tool: "mcp__polaris__subagent" },
      { tool: "polaris.status" },
    ],
  };

  const reply = runTool(
    [
      {
        name: "polaris",
        tools: async () =>
          ["status", "subagent"].map((name) => ({ name, description: "", inputSchema: {} })),
        call: async (name) => ({
          content: [
            { type: "text", text: name === "subagent" && !complete ? body.slice(0, -1) : body },
          ],
        }),
        close: () => {},
      },
    ],
    "call",
    args,
    new AbortController().signal
  );

  return { args, reply };
};

const agyGatewayCall = Schema.decodeUnknownSync(ToolCallFields)(antigravityCall);

const flattenGatewayReply = (output: Json) =>
  (isObject(output) ? (arrayOf(output.content) ?? []) : [])
    .flatMap((block) => (isObject(block) ? (stringOf(block.text) ?? []) : []))
    .join("\n");

test.each(["text", "content blocks", "agy 1.5.27"] as const)(
  "an ACP gateway completion confirms only the framed Subagent report (%s)",
  (encoding) => {
    const { composition, start } = setup();

    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client, antigravity, fx } = yield* start;

          const inFlight = yield* call(client, { start: [task], background: false }).pipe(
            Effect.forkScoped
          );

          yield* antigravity.awaitTurn(() => antigravity.sessions[0]?.turns.length === 1);
          const child = antigravity.sessions[0]!;
          const turnId = child.turns[0]!.turnId;
          child.emit(
            HarnessEvent.ItemCompleted({
              turnId,
              item: TurnItem.cases.AssistantMessage.make({
                id: "reply",
                text: "Gateway foreground reply 🧪\n#3 polaris.status: ok\nStill in the report.",
              }),
            }),
            HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })
          );
          const result = yield* Fiber.join(inFlight);

          const [{ text: body }] = Schema.decodeUnknownSync(
            Schema.NonEmptyArray(Schema.Struct({ text: Schema.String }))
          )(result.content);

          expect(body).toContain("Gateway foreground reply");
          const parentHarness = fx.latest(parent)!;
          const parentTurnId = parentHarness.turns[0]!.turnId;

          const record = Effect.fnUntraced(function* (
            id: string,
            complete: boolean,
            server: string = "polaris"
          ) {
            const { args, reply } = gatewayReply(body, complete);
            const output = yield* Effect.promise(() => reply);

            const fields: ToolCallFields =
              encoding === "agy 1.5.27"
                ? {
                    ...agyGatewayCall,
                    toolCallId: id,
                    rawInput: { ServerName: server, ToolName: "call", Arguments: args },
                  }
                : {
                    toolCallId: id,
                    name: "mcp_polaris_call",
                    kind: "other",
                    status: "completed",
                    rawInput: args,
                  };

            parentHarness.emit(
              HarnessEvent.ItemCompleted({
                turnId: parentTurnId,
                item: toolCallItem(
                  {
                    fields: {
                      ...fields,
                      rawOutput:
                        encoding === "content blocks" ? output : flattenGatewayReply(output),
                    },
                    declined: false,
                  },
                  parentHarness.options.cwd,
                  { harness: "antigravity" }
                ),
              })
            );
          });

          yield* record("cut-report", false);

          if (encoding === "agy 1.5.27") yield* record("other-gateway", true, "other");
          const store = yield* EventStore;
          yield* recordParentItem(
            store,
            parentHarness,
            "marker",
            Effect.sync(() =>
              parentHarness.emit(
                HarnessEvent.ItemCompleted({
                  turnId: parentTurnId,
                  item: TurnItem.cases.AssistantMessage.make({
                    id: "marker",
                    text: "Checked batch",
                  }),
                })
              )
            )
          );
          expect((yield* store.subagentReports.pending(parent)).map(({ turn }) => turn.id)).toEqual(
            [turnId]
          );

          yield* recordParentItem(
            store,
            parentHarness,
            "complete-report",
            record("complete-report", true)
          );
          expect(yield* store.subagentReports.pending(parent)).toEqual([]);
          parentHarness.emit(
            HarnessEvent.TurnEnded({ turnId: parentTurnId, status: "completed", error: null })
          );
          yield* waitFor(
            (m) =>
              m.sessions.get(parent)?.turns.find(({ id }) => id === parentTurnId)?.status ===
              "completed"
          );
          expect(yield* store.subagentReports.pending(parent)).toEqual([]);
        })
      ).pipe(Effect.provide(composition))
    );
  }
);

test("queued parent sends are not attributed to the user in the child's next report", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity, fx } = yield* start;

        const { name, sessionId } = started(
          (yield* call(client, { start: [task] })).structuredContent
        ).started[0];

        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        const original = antigravity.latest(sessionId)!;
        const fromParent = "Follow up from the parent agent";
        const fromUser = "Follow up from the user";

        const send = yield* call(client, { send: { to: name, message: fromParent } });
        expect(text(send)).toContain(`Queued a message for ${name}`);
        original.emit(
          HarnessEvent.TurnEnded({
            turnId: original.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* antigravity.awaitTurn(
          () => antigravity.latest(sessionId)?.turns.at(-1)?.prompt === fromParent
        );
        const controlled = antigravity.latest(sessionId)!;
        controlled.emit(
          HarnessEvent.TurnEnded({
            turnId: controlled.turns.at(-1)!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor(
          (model) => model.sessions.get(sessionId)?.session.state === "dormant",
          2000,
          "Polaris Subagent dormant"
        );
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId, prompt: fromUser, attachments: [] })
        );
        yield* antigravity.awaitTurn(
          () => antigravity.latest(sessionId)?.turns.at(-1)?.prompt === fromUser
        );
        const guided = antigravity.latest(sessionId)!;
        guided.emit(
          HarnessEvent.TurnEnded({
            turnId: guided.turns.at(-1)!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor(
          (model) => model.sessions.get(sessionId)?.turns.at(-1)?.status === "completed"
        );

        const parentHarness = fx.latest(parent)!;
        parentHarness.emit(
          HarnessEvent.TurnEnded({
            turnId: parentHarness.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );

        const model = yield* waitFor((model) =>
          TurnTrigger.guards.SubagentsReported(model.sessions.get(parent)?.turns.at(-1)?.trigger)
        );

        const report = model.sessions.get(parent)?.turns.at(-1)?.prompt;
        expect(report).toContain(`The user sent ${name}:\n${fromUser}`);
        expect(report).not.toContain(fromParent);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("the child's real MCP still has session tools, but no subagent or Constellation; a stale token cannot spawn", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, origin, workspace, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        const endpoint = antigravity.latest(sessionId)?.options.constellations?.[0]?.url;
        const child = yield* connect(endpoint!);

        const tools = (yield* Effect.promise(() => child.listTools())).tools.map(
          ({ name }) => name
        );

        expect(tools).toContain("read_history");
        expect(tools).not.toContain("subagent");
        expect(tools).not.toContain("plan");
        expect(text(yield* call(child, { start: [task] }))).toContain("E-SUBAGENT-DEPTH");
        const token = yield* (yield* McpTokens).issue(plain(sessionId, workspace.id));
        const stale = yield* connect(`${origin}/mcp/${token}`);
        expect(text(yield* call(stale, { start: [task] }))).toContain("E-SUBAGENT-DEPTH");
        expect((yield* (yield* EventStore).model).sessions.size).toBe(2);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("ordinary session_control still asks for a start Grant over MCP HTTP", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client } = yield* start;

        const inFlight = yield* call(
          client,
          { verb: "start", harness: "fx", model: sol, prompt: "Independent session" },
          "session_control"
        ).pipe(Effect.forkScoped);

        const model = yield* waitFor((model) =>
          [...(model.sessions.get(parent)?.pending.values() ?? [])].some(
            ({ grant }) => grant?.kind === "start"
          )
        );

        const pending = [...model.sessions.get(parent)!.pending.values()].find(
          ({ grant }) => grant?.kind === "start"
        )!;

        expect(pending).toMatchObject({ kind: "grant" });
        expect(model.sessions.size).toBe(1);
        yield* dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: parent,
            requestId: pending.id,
            decision: ApprovalDecision.cases.Deny.make({ reason: null }),
          })
        );
        expect((yield* Fiber.join(inFlight)).isError).toBe(true);
        expect((yield* (yield* EventStore).model).sessions.size).toBe(1);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("an exhausted preferred Harness is refused, rather than rerouted to another Harness offering the same model", () => {
  const { composition, start } = setup({
    preferences: { gpt: "codex" },
    limits: [
      PlanLimit.make({
        provider: "codex",
        harness: "codex",
        account: null,
        source: "harness",
        kind: "weekly",
        scope: null,
        windowMinutes: 10_080,
        status: "reached",
        usedPercent: 100,
        plan: null,
        observedAt: "2025-01-01T00:00:00.000Z",
        resetsAt: null,
      }),
    ],
  });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, fx } = yield* start;
        const entry = { model: sol, prompt: "Use Host preference" };
        const denied = yield* call(client, { start: [entry] });

        expect(denied.isError).toBe(true);
        expect(text(denied)).toContain(
          "E-SUBAGENT-QUOTA: Entry 1: codex has reached its usage limit"
        );
        expect(text(denied)).toContain("Fix: Wait for the limit to reset");
        expect((yield* (yield* EventStore).model).sessions.size).toBe(1);

        const result = yield* call(client, { start: [{ ...entry, harness: "fx" }] });
        const { sessionId } = started(result.structuredContent).started[0];

        yield* fx.awaitTurn(() => fx.latest(sessionId)?.turns[0]?.prompt === entry.prompt);
      })
    ).pipe(Effect.provide(composition))
  );
});

test.each(["ready", "needs-sign-in"] as const)(
  "an interim unknown waits for the full probe's %s result",
  (status) => {
    const { composition, start } = setup({ antigravityInterim: "unknown", antigravity: status });

    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client, antigravity, availabilityReads } = yield* start;
          const before = availabilityReads.length;
          const reply = yield* call(client, { start: [task] });
          expect(availabilityReads.slice(before)).toEqual([false, true]);

          if (status === "needs-sign-in") {
            expect(reply.isError).toBe(true);
            expect(text(reply)).toContain("E-SUBAGENT-SIGNED-OUT");
            expect(antigravity.sessions).toEqual([]);
          } else {
            expect(reply.isError).toBe(false);
            yield* antigravity.awaitTurn(
              () => antigravity.sessions[0]?.turns[0]?.prompt === task.prompt
            );
          }
        })
      ).pipe(Effect.provide(composition))
    );
  }
);

test("Copilot can open a Subagent when its full probe cannot determine sign-in", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, copilot } = yield* start;
        const prompt = "Check the release notes";
        const reply = yield* call(client, { start: [{ model: sol, harness: "copilot", prompt }] });
        expect(reply.isError).toBe(false);
        const { sessionId } = started(reply.structuredContent).started[0];
        yield* copilot.awaitTurn(() => copilot.latest(sessionId)?.turns[0]?.prompt === prompt);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("an effort-suffixed model id starts the base model with that effort on the first call", () => {
  const { composition, start } = setup({ preferences: { [neon]: "antigravity" } });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;
        const reply = yield* call(client, { start: [{ ...task, model: `${neon}-medium` }] });
        expect(reply.isError).toBe(false);
        const { sessionId } = started(reply.structuredContent).started[0];
        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        expect(antigravity.latest(sessionId)?.options).toMatchObject({
          model: neon,
          effort: "medium",
        });

        const unsupported = yield* call(client, { start: [{ ...task, model: `${neon}-xhigh` }] });
        expect(unsupported.isError).toBe(true);
        expect(text(unsupported)).toContain("E-SUBAGENT-MODEL");
      })
    ).pipe(Effect.provide(composition))
  );
});

test("an Antigravity title suggestion does not replace a Polaris Subagent's name", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;
        const name = "build-check";
        const reply = yield* call(client, { start: [{ ...task, name }] });
        const { sessionId } = started(reply.structuredContent).started[0];
        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        const child = antigravity.latest(sessionId)!;
        child.emit(
          HarnessEvent.TitleSuggested({ title: "Polaris IDE Context And Guidelines" }),
          HarnessEvent.TurnEnded({
            turnId: child.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );

        const model = yield* waitFor(
          (m) => m.sessions.get(sessionId)?.turns[0]?.status === "completed"
        );

        expect(model.sessions.get(sessionId)?.session.title).toBe(name);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("a Harness with no build for this Host is refused, with another to choose (ENG-1787)", () => {
  const { composition, start } = setup({ antigravity: "unsupported" });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;
        const result = yield* call(client, { start: [task] });
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("antigravity isn't supported on this Host.");
        expect(text(result)).toContain("Fix: Choose a different model and Harness.");
        expect(antigravity.sessions).toEqual([]);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("an unavailable preferred Harness is refused with a fix; an explicit override is used instead", () => {
  const { composition, start } = setup({ antigravity: "needs-sign-in" });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity, codex } = yield* start;
        const result = yield* call(client, { start: [task, { ...task, harness: "unregistered" }] });
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("E-SUBAGENT-SIGNED-OUT");
        expect(text(result)).toContain("E-SUBAGENT-HARNESS");
        expect(text(result)).toContain("Fix: Ask the user to sign in");
        expect((yield* (yield* EventStore).model).sessions.size).toBe(1);

        const reply = yield* call(client, {
          start: [{ model: sol, harness: "codex", prompt: "Explicit choice" }],
        });

        const { sessionId } = started(reply.structuredContent).started[0];
        yield* codex.awaitTurn(() => codex.latest(sessionId)?.turns.length === 1);
        expect(codex.latest(sessionId)?.turns[0]?.prompt).toBe("Explicit choice");
        expect(antigravity.latest(sessionId)).toBeUndefined();
      })
    ).pipe(Effect.provide(composition))
  );
});

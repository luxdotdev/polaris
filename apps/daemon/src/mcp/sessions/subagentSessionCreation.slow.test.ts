import { expect, test } from "bun:test";
import { ApprovalDecision, Command, SessionId, SessionPlacement } from "@polaris/protocol";
import { Effect, Fiber } from "effect";
import { Engine } from "../../engine/Engine.ts";
import { cid, waitFor } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { EventStore } from "../../store/EventStore.ts";
import {
  call,
  connect,
  dispatch,
  parent,
  setup,
  started,
  task,
  text,
} from "./subagents.testing.ts";

test("a Workspace start Grant lets the parent start Agent Sessions, not its Polaris Subagent", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity, workspace } = yield* start;
        const store = yield* EventStore;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);

        const child = yield* connect(
          antigravity.latest(sessionId)!.options.constellations![0]!.url
        );

        const args = { verb: "start", harness: "fx", prompt: "Independent work" };

        const startWithApproval = yield* call(client, args, "session_control").pipe(
          Effect.forkScoped
        );

        const waiting = yield* waitFor((model) =>
          [...(model.sessions.get(parent)?.pending.values() ?? [])].some(
            ({ grant }) => grant?.kind === "start"
          )
        );

        const request = [...waiting.sessions.get(parent)!.pending.values()].find(
          ({ grant }) => grant?.kind === "start"
        )!;

        yield* dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: parent,
            requestId: request.id,
            decision: ApprovalDecision.cases.Allow.make({
              remember: true,
              grantScope: "workspace",
            }),
          })
        );
        expect((yield* Fiber.join(startWithApproval)).isError).not.toBe(true);
        const before = yield* store.model;
        expect(before.workspaces.get(workspace.id)?.sessionGrant).toContain("start");
        expect(before.sessions.size).toBe(3);

        const denied = yield* call(child, args, "session_control");
        const after = yield* store.model;
        expect([...after.sessions.keys()]).toEqual([...before.sessions.keys()]);
        expect(after.sessions.get(sessionId)?.pending.size).toBe(0);
        expect(denied.isError).toBe(true);
        expect(text(denied)).toContain("depth limit 1");
        expect(text(denied)).toContain("Fix: Ask the parent's agent");

        const next = yield* call(client, { ...args, requestId: "fresh-start" }, "session_control");
        expect(next.isError).not.toBe(true);
        expect((yield* store.model).sessions.size).toBe(4);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("the Engine refuses both session-creating commands from a preauthorized Polaris Subagent", () => {
  const { composition, start } = setup({ inMemory: true });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, fx, workspace } = yield* start;
        const store = yield* EventStore;
        const engine = yield* Engine;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        const harness = fx.latest(parent)!;
        const turnId = harness.turns[0]!.turnId;
        harness.emit(HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }));
        yield* waitFor(
          (model) =>
            model.sessions.get(parent)?.turns.find(({ id }) => id === turnId)?.status ===
            "completed"
        );
        const target = SessionId.make("independent-session");

        const commands = [
          Command.cases.StartSession.make({
            sessionId: target,
            workspaceId: workspace.id,
            harness: "fx",
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: null,
            effort: null,
            prompt: "Independent work",
            attachments: [],
          }),
          Command.cases.ForkSession.make({
            sessionId: target,
            fromSessionId: parent,
            fromTurnId: turnId,
            harness: "fx",
            model: null,
            effort: null,
          }),
        ];

        for (const command of commands) {
          const denied = yield* Effect.flip(
            engine.dispatch({
              commandId: cid(),
              deviceLabel: "test",
              agentSessionId: sessionId,
              agentAuthorized: true,
              command,
            })
          );

          expect("reason" in denied ? denied.reason : null).toContain("depth limit 1");
          expect((yield* store.model).sessions.has(target)).toBe(false);
        }
      })
    ).pipe(Effect.provide(composition))
  );
});

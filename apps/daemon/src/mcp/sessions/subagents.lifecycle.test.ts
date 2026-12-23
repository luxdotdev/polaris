import { expect, test } from "bun:test";
import {
  Command,
  CommandRejected,
  DomainEvent,
  type PermissionMode,
  type SessionId,
} from "@polaris/protocol";
import { Effect, Option, Result } from "effect";
import { waitFor } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { EventStore } from "../../store/EventStore.ts";
import { call, dispatch, parent, setup, started, task, text } from "./subagents.testing.ts";

test("busy sends queue once, a finished Subagent wakes on send, and MCP stop ends its current Turn", () => {
  const { composition, start } = setup({ inMemory: true });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        const harness = antigravity.latest(sessionId)!;

        const send = {
          send: { to: "neon", message: "Check the tests too" },
          requestId: "additional",
        };

        expect(text(yield* call(client, send))).toContain("Queued a message for neon");
        yield* call(client, send);
        expect(harness.turns.map(({ prompt }) => prompt)).toEqual([task.prompt]);
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: harness.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* antigravity.awaitTurn(() => harness.turns.length === 2);
        expect(harness.turns[1]?.prompt).toBe(send.send.message);
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: harness.turns[1]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor((model) => model.sessions.get(sessionId)?.session.state === "dormant");
        expect(
          text(yield* call(client, { send: { to: "neon", message: "Wake up again" } }))
        ).toContain("Sent to neon");
        yield* antigravity.awaitTurn(
          () => antigravity.latest(sessionId)?.turns[0]?.prompt === "Wake up again"
        );
        expect(text(yield* call(client, { stop: { to: "neon" } }))).toContain("Stopping neon");

        const model = yield* waitFor(
          (m) => m.sessions.get(sessionId)?.turns.at(-1)?.status === "interrupted"
        );

        expect(model.sessions.get(sessionId)?.turns.map(({ status }) => status)).toEqual([
          "completed",
          "completed",
          "interrupted",
        ]);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("interrupting the parent's Turn leaves the child running; archiving the parent stops it and clears its queue", () => {
  const { composition, start } = setup({ inMemory: true });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity, workspace } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        yield* call(client, { send: { to: "neon", message: "Queued work" } });
        yield* dispatch(Command.cases.Interrupt.make({ sessionId: parent }));

        const model = yield* waitFor(
          (m) => m.sessions.get(parent)?.turns.at(-1)?.status === "interrupted"
        );

        expect(model.sessions.get(sessionId)?.turns.at(-1)?.status).toBe("working");
        expect(antigravity.latest(sessionId)?.interrupts).toBe(0);
        yield* dispatch(
          Command.cases.ArchiveSession.make({ sessionId: parent, deleteMergedBranch: false })
        );
        yield* waitFor((m) => m.sessions.get(sessionId)?.turns.at(-1)?.status === "interrupted");
        expect(antigravity.latest(sessionId)?.interrupts).toBe(1);

        const result = yield* Effect.result(
          dispatch(
            Command.cases.SendTurn.make({ sessionId, prompt: "Don't wake", attachments: [] })
          )
        );

        expect(Result.getFailure(result)).toEqual(
          Option.some(
            expect.objectContaining({
              reason: "The Polaris Subagent's parent was archived.",
            })
          )
        );
        yield* dispatch(Command.cases.RemoveWorkspace.make({ workspaceId: workspace.id }));

        const removed = yield* (yield* EventStore).model;
        expect(removed.sessions.has(sessionId)).toBe(false);
      })
    ).pipe(Effect.provide(composition))
  );
});

const setMode = (sessionId: SessionId, permissionMode: PermissionMode) =>
  dispatch(Command.cases.SetPermissionMode.make({ sessionId, permissionMode }));

test("tightening atomically caps a working Subagent and its next send runs at the lower mode", () => {
  const { composition, start } = setup({ inMemory: true, mode: "full-access" });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        const running = antigravity.latest(sessionId)!;
        expect(running.options.permissionMode).toBe("full-access");

        const store = yield* EventStore;
        const before = (yield* store.model).sequence;
        const { sequence } = yield* setMode(parent, "supervised");

        if (sequence === null) return yield* Effect.die("Mode change did not commit");

        const events = yield* store.readEvents({ after: before, upTo: sequence, sessionId: null });

        const changes = events.filter(({ event }) =>
          DomainEvent.guards.SessionPermissionModeChanged(event)
        );

        expect(changes.map(({ event }) => event)).toEqual([
          DomainEvent.cases.SessionPermissionModeChanged.make({
            sessionId,
            permissionMode: "supervised",
          }),
          DomainEvent.cases.SessionPermissionModeChanged.make({
            sessionId: parent,
            permissionMode: "supervised",
          }),
        ]);
        const fence = events.find(({ event }) => DomainEvent.guards.SessionChildStopChanged(event));
        expect(fence?.event).toMatchObject({ sessionId, pending: true });
        expect(changes.every(({ commandId }) => commandId === fence?.commandId)).toBe(true);
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");
        expect(running.interrupts).toBe(1);

        const refused = yield* Effect.flip(setMode(sessionId, "auto"));
        expect(refused instanceof CommandRejected && refused.reason).toContain(
          "above its parent's permission mode"
        );
        yield* setMode(parent, "full-access");
        expect((yield* store.model).sessions.get(sessionId)?.session.permissionMode).toBe(
          "supervised"
        );
        expect(
          text(yield* call(client, { send: { to: "neon", message: "Review the result" } }))
        ).toContain("Sent to neon");
        yield* antigravity.awaitTurn(
          () => antigravity.latest(sessionId)?.turns[0]?.prompt === "Review the result"
        );
        expect(antigravity.latest(sessionId)?.options.permissionMode).toBe("supervised");
      })
    ).pipe(Effect.provide(composition))
  );
});

test("parent and user sends refuse a dormant Subagent with a stale permission mode", () => {
  const { composition, start } = setup({ inMemory: true });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        const running = antigravity.latest(sessionId)!;
        running.emit(
          HarnessEvent.TurnEnded({
            turnId: running.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");

        // A journal written before permission changes cascaded.
        const store = yield* EventStore;
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionPermissionModeChanged.make({
                sessionId,
                permissionMode: "full-access",
              }),
            ]),
        });
        expect(
          text(yield* call(client, { send: { to: "neon", message: "Check the output" } }))
        ).toContain("above its parent's permission mode");

        const result = yield* Effect.result(
          dispatch(
            Command.cases.SendTurn.make({
              sessionId,
              prompt: "Check the output",
              attachments: [],
            })
          )
        );

        const refusal = Option.getOrUndefined(Result.getFailure(result));
        expect(refusal instanceof CommandRejected && refusal.reason).toContain(
          "above its parent's permission mode"
        );
        expect((yield* store.model).sessions.get(sessionId)?.session.turnCount).toBe(1);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("the same Cursor Harness starts in plan when supervised is unavailable", () => {
  const { composition, start } = setup({ inMemory: true, mode: "supervised" });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, cursor } = yield* start;

        const result = yield* call(client, {
          start: [{ model: "cursor-model", harness: "cursor", prompt: "Read the build" }],
        });

        expect(result.isError).toBe(false);
        const { sessionId } = started(result.structuredContent).started[0];
        yield* cursor.awaitTurn(() => cursor.latest(sessionId)?.turns.length === 1);
        expect(cursor.latest(sessionId)?.options.permissionMode).toBe("plan");
        expect(cursor.latest(sessionId)?.turns[0]?.prompt).toBe("Read the build");
      })
    ).pipe(Effect.provide(composition))
  );
});

test("MCP refuses a follow-up in an unsupported capped mode before recording a Turn", () => {
  const { composition, start } = setup({ inMemory: true, mode: "full-access" });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, cursor } = yield* start;

        const result = yield* call(client, {
          start: [{ model: "cursor-model", harness: "cursor", prompt: "Run the build" }],
        });

        const { name, sessionId } = started(result.structuredContent).started[0];
        yield* cursor.awaitTurn(() => cursor.latest(sessionId)?.turns.length === 1);
        yield* setMode(parent, "supervised");
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");

        const args = { send: { to: name, message: "Review the result" } };
        const denied = yield* call(client, args);
        expect(denied.isError).toBe(true);
        expect(text(denied)).toContain("E-SUBAGENT-PERMISSION");
        expect(text(denied)).toMatch(/Fix:.*plan/);
        expect((yield* (yield* EventStore).model).sessions.get(sessionId)?.session.turnCount).toBe(
          1
        );

        yield* setMode(sessionId, "plan");
        expect(text(yield* call(client, args))).toContain(`Sent to ${name}.`);
        yield* cursor.awaitTurn(
          () => cursor.latest(sessionId)?.turns[0]?.prompt === args.send.message
        );
        expect(cursor.latest(sessionId)?.options.permissionMode).toBe("plan");
      })
    ).pipe(Effect.provide(composition))
  );
});

test("MCP suggests a supported mode up to the parent's cap without raising the Subagent", () => {
  const { composition, start } = setup({
    inMemory: true,
    mode: "supervised",
    antigravityRefusedModes: { plan: "This Harness does not support plan" },
  });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;
        const result = yield* call(client, { start: [task] });
        const { name, sessionId } = started(result.structuredContent).started[0];
        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        yield* setMode(parent, "plan");
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");
        yield* setMode(parent, "supervised");

        const args = { send: { to: name, message: "Review the result" } };
        const denied = yield* call(client, args);
        expect(denied.isError).toBe(true);
        expect(text(denied)).toContain(
          `Ask the user to set ${name}'s permission mode to supervised`
        );
        const store = yield* EventStore;
        expect((yield* store.model).sessions.get(sessionId)?.session).toMatchObject({
          permissionMode: "plan",
          turnCount: 1,
        });

        yield* setMode(sessionId, "supervised");
        expect(text(yield* call(client, args))).toContain(`Sent to ${name}.`);
        yield* antigravity.awaitTurn(
          () => antigravity.latest(sessionId)?.turns[0]?.prompt === args.send.message
        );
      })
    ).pipe(Effect.provide(composition))
  );
});

test("a Subagent whose Harness cannot enforce the cap stops and cannot run again in that mode", () => {
  const refusal = "This Harness does not support plan";

  const { composition, start } = setup({
    inMemory: true,
    mode: "full-access",
    antigravityRefusedModes: { plan: refusal },
  });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        const running = antigravity.latest(sessionId)!;

        yield* setMode(parent, "plan");
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");
        expect(running.interrupts).toBe(1);
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId, prompt: "Review the result", attachments: [] })
        );
        const failed = yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "failed");
        expect(failed.sessions.get(sessionId)?.session.permissionMode).toBe("plan");
        expect(failed.sessions.get(sessionId)?.turns.at(-1)?.status).toBe("failed");
        expect(antigravity.sessions).toEqual([running]);
        expect(running.turns.map(({ prompt }) => prompt)).toEqual([task.prompt]);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("an archived Subagent is capped upon unarchiving, before it can start a Turn", () => {
  const { composition, start } = setup({ inMemory: true, mode: "full-access" });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* antigravity.awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1);
        const running = antigravity.latest(sessionId)!;
        running.emit(
          HarnessEvent.TurnEnded({
            turnId: running.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");
        yield* dispatch(
          Command.cases.ArchiveSession.make({ sessionId, deleteMergedBranch: false })
        );
        yield* setMode(parent, "supervised");
        const store = yield* EventStore;
        expect((yield* store.model).sessions.get(sessionId)?.session.permissionMode).toBe(
          "full-access"
        );
        yield* dispatch(Command.cases.UnarchiveSession.make({ sessionId }));
        expect((yield* store.model).sessions.get(sessionId)?.session).toMatchObject({
          permissionMode: "supervised",
          state: "dormant",
        });
      })
    ).pipe(Effect.provide(composition))
  );
});

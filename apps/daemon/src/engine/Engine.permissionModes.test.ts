/** A permission mode the session's Harness can't keep is refused at decide time (ENG-1052). */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Command,
  CommandRejected,
  type PermissionMode,
  SessionId,
  SessionPlacement,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, type Layer } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

type Env = Engine | EventStore;

const REFUSAL =
  "Cursor CLI applies edits without asking: pick auto-edits, auto, full access or plan.";

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const setup = () => {
  const cursor = makeFakeDriver("cursor", { refusedModes: { supervised: REFUSAL } });

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [cursor],
  });

  return { cursor, layer };
};

const registerWorkspace = Effect.gen(function* () {
  const repo = fakeRepo();
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
  const model = yield* (yield* EventStore).model;

  return [...model.workspaces.values()].find((w) => w.path === repo)!.id;
});

const start = (workspaceId: WorkspaceId, sessionId: SessionId, permissionMode: PermissionMode) =>
  dispatch(
    Command.cases.StartSession.make({
      sessionId,
      workspaceId,
      harness: "cursor",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode,
      model: null,
      effort: null,
      prompt: "Fix the flaky test",
      attachments: [],
    })
  );

test("a start in a mode the Harness can't keep is refused with its reason, and nothing is committed", async () => {
  const { cursor, layer } = setup();

  await run(
    layer,
    Effect.gen(function* () {
      const workspaceId = yield* registerWorkspace;
      const s = SessionId.make("s-refused");
      const before = (yield* (yield* EventStore).model).sessions.size;

      const refused = yield* Effect.flip(start(workspaceId, s, "supervised"));

      expect(refused).toBeInstanceOf(CommandRejected);
      expect(refused).toMatchObject({ reason: REFUSAL });
      expect((yield* (yield* EventStore).model).sessions.has(s)).toBe(false);
      expect((yield* (yield* EventStore).model).sessions.size).toBe(before);
      expect(cursor.sessions).toHaveLength(0);
    })
  );
});

test("a switch to a mode the Harness can't keep is refused; the record and the Harness keep the old mode", async () => {
  const { cursor, layer } = setup();

  await run(
    layer,
    Effect.gen(function* () {
      const workspaceId = yield* registerWorkspace;
      const s = SessionId.make("s-switch");

      yield* start(workspaceId, s, "auto-edits");
      yield* waitFor((m) => m.sessions.get(s)?.session.state === "working");

      const refused = yield* Effect.flip(
        dispatch(
          Command.cases.SetPermissionMode.make({ sessionId: s, permissionMode: "supervised" })
        )
      );

      expect(refused).toBeInstanceOf(CommandRejected);
      expect(refused).toMatchObject({ reason: REFUSAL });
      expect((yield* (yield* EventStore).model).sessions.get(s)?.session.permissionMode).toBe(
        "auto-edits"
      );
      expect(cursor.latest(s)?.modes).toEqual([]);

      // A mode it keeps still switches, so the refusal is the mode's, not the command's.
      yield* dispatch(
        Command.cases.SetPermissionMode.make({ sessionId: s, permissionMode: "plan" })
      );
      const model = yield* waitFor((m) => m.sessions.get(s)?.session.permissionMode === "plan");

      expect(model.sessions.get(s)?.session.permissionMode).toBe("plan");
      yield* waitUntil(() => cursor.latest(s)?.modes.length === 1);
      expect(cursor.latest(s)?.modes).toEqual(["plan"]);
    })
  );
});

test.each([
  ["plan", "fx has no read-only mode: pick supervised, auto or full access."],
  ["auto-edits", "fx has no edits-only mode: pick supervised, auto or full access."],
] as const)("a Fork to fx refuses the parent's %s mode before committing", async (mode, reason) => {
  const parentDriver = makeFakeDriver("cursor", { onTurn: completesTurns() });
  const fx = makeFakeDriver("fx", { refusedModes: { [mode]: reason } });

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [parentDriver, fx],
  });

  await run(
    layer,
    Effect.gen(function* () {
      const workspaceId = yield* registerWorkspace;
      const fromSessionId = SessionId.make("fork-parent");
      const sessionId = SessionId.make("fork-child");
      yield* start(workspaceId, fromSessionId, mode);
      const before = yield* waitFor((m) => m.sessions.get(fromSessionId)?.session.state === "idle");
      const fromTurnId = before.sessions.get(fromSessionId)!.turns[0]!.id;

      const fork = Command.cases.ForkSession.make({
        sessionId,
        fromSessionId,
        fromTurnId,
        harness: "fx",
        model: null,
        effort: null,
      });

      const result = yield* Effect.flip(dispatch(fork));

      expect(result).toBeInstanceOf(CommandRejected);
      expect(result).toMatchObject({ reason });
      const store = yield* EventStore;
      expect((yield* store.model).sessions.has(sessionId)).toBe(false);

      yield* dispatch(
        Command.cases.SetPermissionMode.make({
          sessionId: fromSessionId,
          permissionMode: "supervised",
        })
      );
      yield* dispatch(fork);
      expect((yield* store.model).sessions.get(sessionId)?.session.permissionMode).toBe(
        "supervised"
      );
    })
  );
});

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
  const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));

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

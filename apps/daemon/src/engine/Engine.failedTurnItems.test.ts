import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, SessionId, SessionPlacement, TurnItem } from "@polaris/protocol";
import { Effect, type Layer, Predicate } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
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
} from "./testing.ts";

type Env = Engine | EventStore;

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const HARNESS_ERROR = TurnItem.cases.Error.make({ id: "e1", message: "stream disconnected" });

/** A session working on its first Turn. */
const start = (sessionId: SessionId) =>
  Effect.gen(function* () {
    const repo = fakeRepo();
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));
    const workspace = [...model.workspaces.values()].find((w) => w.path === repo)!;
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: workspace.id,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Fix the build",
        attachments: [],
      })
    );
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
  });

/** The session's Error item messages, as the log has them. */
const errorMessages = (sessionId: SessionId) =>
  Effect.gen(function* () {
    const store = yield* EventStore;

    const events = yield* store.readEvents({
      after: 0,
      upTo: (yield* store.model).sequence,
      sessionId,
    });

    return events.flatMap(({ event }) =>
      Predicate.isTagged(event, "TurnItemCompleted") && Predicate.isTagged(event.item, "Error")
        ? [event.item.message]
        : []
    );
  });

test.each([
  { harnessItem: false, expected: ["The Turn failed"] },
  { harnessItem: true, expected: ["stream disconnected"] },
])(
  "a Turn failed with no reason gets one Error item (Harness item: $harnessItem)",
  async ({ harnessItem, expected }) => {
    const driver = makeFakeDriver("claude");
    const sessionId = SessionId.make(`s-failed-${harnessItem}`);

    const messages = await run(
      engineLayer({
        filename: join(tempDir(), "state.sqlite"),
        fakes: makeFakes(),
        drivers: [driver],
      }),
      Effect.gen(function* () {
        yield* start(sessionId);
        const harness = driver.latest(sessionId)!;
        const turnId = harness.turns[0]!.turnId;

        if (harnessItem) harness.emit(HarnessEvent.ItemCompleted({ turnId, item: HARNESS_ERROR }));
        harness.emit(HarnessEvent.TurnEnded({ turnId, status: "failed", error: null }));
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "failed");

        return yield* errorMessages(sessionId);
      })
    );

    expect(messages).toEqual([...expected]);
  }
);

test("the Harness's Error item still counts after a Daemon restart and Continue", async () => {
  const fakes = makeFakes();
  const filename = join(tempDir(), "state.sqlite");
  const sessionId = SessionId.make("s-failed-restart");
  const before = makeFakeDriver("claude");

  await run(
    engineLayer({ filename, fakes, drivers: [before] }),
    Effect.gen(function* () {
      yield* start(sessionId);
      const harness = before.latest(sessionId)!;
      const turnId = harness.turns[0]!.turnId;
      harness.emit(
        HarnessEvent.CursorAssigned({ cursor: "c-failed" }),
        HarnessEvent.ItemCompleted({ turnId, item: HARNESS_ERROR })
      );
      yield* errorMessages(sessionId).pipe(Effect.repeat({ until: (m) => m.length === 1 }));
    })
  );

  const after = makeFakeDriver("claude");

  const messages = await run(
    engineLayer({ filename, fakes, drivers: [after] }),
    Effect.gen(function* () {
      yield* dispatch(Command.cases.Continue.make({ sessionId }));
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
      const harness = after.latest(sessionId)!;
      const turnId = harness.turns[0]!.turnId;
      harness.emit(HarnessEvent.TurnEnded({ turnId, status: "failed", error: null }));
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "failed");

      return yield* errorMessages(sessionId);
    })
  );

  expect(messages).toEqual(["stream disconnected"]);
});

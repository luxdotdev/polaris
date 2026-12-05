/** Stop through the Engine (README.md, "Stop"): the request is recorded, and a silent Harness is closed. */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Capability, Command, Sequence, SessionId, SessionPlacement } from "@polaris/protocol";
import { Duration, Effect, type Layer, Predicate, Stream } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  type FakeDriver,
  type FakeHarnessSession,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

type Env = Engine | EventStore;

const S = SessionId.make("s-stop");

const GRACE = Duration.millis(60);

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const layerFor = (driver: FakeDriver, interruptGrace: Duration.Input = GRACE) =>
  engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [driver],
    interruptGrace,
  });

/** A session whose first Turn the fake Harness is working on. */
const working = (driver: FakeDriver) =>
  Effect.gen(function* () {
    const repo = fakeRepo();
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    const model = yield* waitFor((m) => m.workspaces.size === 1);

    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId: S,
        workspaceId: [...model.workspaces.keys()][0]!,
        harness: driver.driver.kind,
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "run the whole suite",
        attachments: [],
      })
    );
    yield* waitFor((m) => m.sessions.get(S)?.session.state === "working");

    return driver.latest(S)!;
  });

const interrupt = dispatch(Command.cases.Interrupt.make({ sessionId: S }));

const session = Effect.map(
  Effect.flatMap(EventStore, (store) => store.model),
  (model) => model.sessions.get(S)!
);

/** Ends the Turn in flight Interrupted, as a Harness that honours an interrupt does. */
const confirms = (harness: FakeHarnessSession) => [
  HarnessEvent.TurnEnded({
    turnId: harness.turns.at(-1)!.turnId,
    status: "interrupted",
    error: null,
  }),
];

describe("Stop", () => {
  test("a Harness that never ends the Turn is closed after the grace, and the Turn ends Interrupted", async () => {
    const driver = makeFakeDriver("claude");

    await run(
      layerFor(driver),
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;

        // Recorded at once, while the Harness still works on it.
        const pending = (yield* session).turns[0]!;
        expect(pending.status).toBe("working");
        expect(pending.interruptRequestedAt).not.toBeNull();
        yield* waitUntil(() => harness.interrupts === 1);
        expect(harness.closed).toBe(false);

        const model = yield* waitFor((m) => m.sessions.get(S)?.session.state === "dormant");
        const stopped = model.sessions.get(S)!.turns[0]!;
        expect(stopped.status).toBe("interrupted");
        expect(stopped.interruptRequestedAt).toBe(pending.interruptRequestedAt);
        expect(Date.parse(stopped.endedAt!)).toBeGreaterThanOrEqual(
          Date.parse(stopped.interruptRequestedAt!)
        );
        yield* waitUntil(() => harness.closed);

        // The Turn is the user's to continue, on a fresh Harness.
        yield* dispatch(Command.cases.Continue.make({ sessionId: S }));
        yield* waitUntil(() => driver.sessions.length === 2);

        const continued = (yield* waitFor(
          (m) => m.sessions.get(S)?.session.state === "working"
        )).sessions.get(S)!.turns[0]!;

        expect(continued).toMatchObject({ status: "working", interruptRequestedAt: null });
      })
    );
  });

  test("a Harness that ends the Turn in time stays open", async () => {
    const driver = makeFakeDriver("codex", { onInterrupt: confirms });

    await run(
      layerFor(driver),
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        yield* Effect.sleep(Duration.times(GRACE, 3));

        const after = yield* session;
        expect(after.session.state).toBe("idle");
        expect(after.turns[0]).toMatchObject({ status: "interrupted" });
        expect(after.turns[0]!.interruptRequestedAt).not.toBeNull();
        expect(harness.closed).toBe(false);
      })
    );
  });

  test("an interrupt call that hangs doesn't hold the session: the next Turn runs", async () => {
    const driver = makeFakeDriver("claude", { interruptReply: Effect.never });

    await run(
      layerFor(driver),
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "dormant");
        yield* waitUntil(() => harness.closed);

        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId: S, prompt: "now", attachments: [] })
        );
        yield* waitUntil(() => driver.latest(S)?.turns.at(-1)?.prompt === "now");
        expect(driver.sessions).toHaveLength(2);
      })
    );
  });

  test("a Stop soon after another Turn's gets its own grace", async () => {
    let asked = 0;

    const driver = makeFakeDriver("codex", {
      onInterrupt: (harness) => (asked++ === 0 ? confirms(harness) : []),
    });

    await run(
      layerFor(driver, Duration.millis(150)),
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId: S, prompt: "next", attachments: [] })
        );
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "working");

        // Still inside the first Turn's grace: this Stop, unanswered, must end the second Turn.
        yield* interrupt;
        const model = yield* waitFor((m) => m.sessions.get(S)?.session.state === "dormant");
        expect(model.sessions.get(S)!.turns.map((t) => t.status)).toEqual([
          "interrupted",
          "interrupted",
        ]);
        yield* waitUntil(() => harness.closed);
      })
    );
  });

  test("InterruptRequested reaches only Clients that announced session.interrupt-requested", async () => {
    const driver = makeFakeDriver("codex", { onInterrupt: confirms });

    await run(
      layerFor(driver),
      Effect.gen(function* () {
        yield* working(driver);
        yield* interrupt;
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        const engine = yield* Engine;

        const tagsFor = (capabilities: ReadonlyArray<Capability>) =>
          engine
            .subscribeSession({
              sessionId: S,
              afterSequence: Sequence.make(1),
              turnLimit: null,
              capabilities,
            })
            .pipe(
              Stream.takeUntil((item) => Predicate.isTagged(item, "Synchronized")),
              Stream.runCollect,
              Effect.map((items) =>
                items.flatMap((item) =>
                  Predicate.isTagged(item, "Event") ? [item.envelope.event._tag] : []
                )
              )
            );

        const announced = yield* tagsFor(["session.interrupt-requested"]);
        const older = yield* tagsFor([]);

        expect(announced).toContain("InterruptRequested");
        expect(older).toContain("TurnEnded");
        expect(older).not.toContain("InterruptRequested");
      })
    );
  });
});

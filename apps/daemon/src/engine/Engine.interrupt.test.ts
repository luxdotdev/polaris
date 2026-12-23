/** Stop through the Engine (README.md, "Stop"): the request is recorded, and a silent Harness is closed. */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Command, CommandRejected } from "@polaris/protocol";
import { Clock, Deferred, Duration, Effect, Fiber, Layer, Schema, Struct } from "effect";
import { TestClock } from "effect/testing";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  confirms,
  dispatch,
  GRACE,
  interrupt,
  layerOn,
  S,
  session,
  tagsFor,
  working as startWorking,
} from "./Engine.interrupt.testing.ts";
import {
  cid,
  engineLayer,
  type FakeDriver,
  type FakeHarnessSession,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

type Env = Engine | EventStore;

const run = <A, E>(
  layer: Layer.Layer<Env>,
  scenario: (clock: TestClock.TestClock, pending: Set<symbol>) => Effect.Effect<A, E, Env>
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const clock = yield* TestClock.make({ warningDelay: "1 minute" });
        const pending = new Set<symbol>();

        const observed: Clock.Clock = {
          ...clock,
          sleep: (duration) =>
            Duration.toMillis(duration) !== Duration.toMillis(GRACE)
              ? clock.sleep(duration)
              : Effect.suspend(() => {
                  const token = Symbol();
                  pending.add(token);

                  return clock
                    .sleep(duration)
                    .pipe(Effect.ensuring(Effect.sync(() => void pending.delete(token))));
                }),
        };

        return yield* scenario(clock, pending).pipe(
          Effect.provide(layer.pipe(Layer.provide(Layer.succeed(Clock.Clock)(observed)))),
          Effect.provideService(Clock.Clock, observed)
        );
      })
    )
  );

const layerFor = (driver: FakeDriver) => layerOn(makeFakes(), driver, GRACE);

const working = Effect.fnUntraced(function* (driver: FakeDriver) {
  yield* startWorking(driver);
  yield* waitUntil(() => driver.latest(S)?.turns.length === 1);

  return driver.latest(S)!;
});

const asked = (harness: FakeHarnessSession, count = 1) =>
  waitUntil(() => harness.interrupts === count, undefined, "the Harness receives Stop");

const settle = (harness: FakeHarnessSession, pending: Set<symbol>) =>
  Effect.gen(function* () {
    harness.emit(...confirms(harness));
    yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
    yield* waitUntil(() => pending.size === 0, undefined, "the settled Stop has no timer");
  });

describe("Stop", () => {
  test("an admitted Stop still cancels and expires after its Client disconnects", async () => {
    const driver = makeFakeDriver("claude");
    const commandId = cid("disconnect-stop");
    const admitted = Effect.runSync(Deferred.make<void>());
    const finish = Effect.runSync(Deferred.make<void>());

    const layer = engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      drivers: [driver],
      fakes: makeFakes(),
      interruptGrace: GRACE,
      wrapStore: (store) => ({
        ...store,
        commit: (options) =>
          options.commandId !== commandId
            ? store.commit(options)
            : store.commit({
                ...options,
                decide: (model) =>
                  Deferred.succeed(admitted, undefined).pipe(
                    Effect.andThen(Deferred.await(finish)),
                    Effect.andThen(options.decide(model))
                  ),
              }),
      }),
    });

    await run(layer, (clock, pending) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);
        const engine = yield* Engine;

        const request = {
          commandId,
          command: Command.cases.Interrupt.make({ sessionId: S }),
          deviceLabel: "MacBook",
        };

        const caller = yield* Effect.forkChild(engine.dispatch(request));

        yield* Deferred.await(admitted);
        yield* Fiber.interrupt(caller);
        yield* Deferred.succeed(finish, undefined);
        yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.interruptRequestedAt != null);
        yield* engine.dispatch(request);
        yield* asked(harness);
        yield* waitUntil(() => pending.size > 0);
        yield* clock.adjust(GRACE);
        yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.status === "interrupted");
        expect(harness.interrupts).toBe(1);
        yield* waitUntil(() => harness.closed);
      }).pipe(Effect.ensuring(Deferred.succeed(finish, undefined)))
    );
  });

  test("a Harness that never ends the Turn is closed after the grace, and the Turn ends Interrupted", async () => {
    const driver = makeFakeDriver("claude");

    await run(layerFor(driver), (clock, pendingTimers) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;

        // Recorded at once, while the Harness still works on it.
        const pending = (yield* session).turns[0]!;
        expect(pending.status).toBe("working");
        expect(pending.interruptRequestedAt).not.toBeNull();
        yield* asked(harness);
        yield* waitUntil(() => pendingTimers.size > 0);
        expect(harness.closed).toBe(false);
        yield* clock.adjust(GRACE);

        const model = yield* waitFor((m) => m.sessions.get(S)?.session.state === "dormant");
        const stopped = model.sessions.get(S)!.turns[0]!;
        expect(stopped.status).toBe("interrupted");
        expect(stopped.interruptRequestedAt).toBe(pending.interruptRequestedAt);
        expect(Date.parse(stopped.endedAt!) - Date.parse(pending.interruptRequestedAt!)).toBe(
          Duration.toMillis(GRACE)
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

  test("a Harness without exit confirmation stays attached after the grace", async () => {
    const fake = makeFakeDriver("claude");

    const driver: FakeDriver = {
      ...fake,
      driver: {
        ...fake.driver,
        open: (options) =>
          fake.driver
            .open(options)
            .pipe(Effect.map((session) => Struct.omit(session, ["closeIfExclusive"]))),
      },
    };

    await run(layerFor(driver), (clock, pending) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* asked(harness);
        yield* waitUntil(() => pending.size > 0);
        yield* clock.adjust(GRACE);
        yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null);
        expect((yield* session).turns[0]).toMatchObject({ status: "working", endedAt: null });
        expect(harness.closed).toBe(false);
      })
    );
  });

  test("a Harness that ends the Turn in time stays open", async () => {
    const driver = makeFakeDriver("codex");

    await run(layerFor(driver), (clock, pending) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* asked(harness);
        yield* waitUntil(() => pending.size > 0);
        yield* settle(harness, pending);
        yield* clock.adjust(Duration.times(GRACE, 3));

        const after = yield* session;
        expect(after.session.state).toBe("idle");
        expect(after.turns[0]).toMatchObject({ status: "interrupted" });
        expect(after.turns[0]!.interruptRequestedAt).not.toBeNull();
        expect(harness.closed).toBe(false);
      })
    );
  });

  test("a Stop naming a Turn that ended can't stop the Turn another Client started since", async () => {
    const driver = makeFakeDriver("codex");

    await run(layerFor(driver), (_, pending) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);
        const shown = harness.turns[0]!.turnId;

        harness.emit(HarnessEvent.TurnEnded({ turnId: shown, status: "completed", error: null }));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId: S, prompt: "next", attachments: [] })
        );
        yield* waitUntil(() => harness.turns.length === 2);
        const inFlight = harness.turns[1]!.turnId;

        const stale = Command.cases.Interrupt.make({ sessionId: S, turnId: shown });

        expect(yield* Effect.flip(dispatch(stale))).toBeInstanceOf(CommandRejected);
        expect(yield* Effect.flip(dispatch(Struct.assign(stale, { force: true })))).toBeInstanceOf(
          CommandRejected
        );
        // A later command on the session has run: the refused Stop reached no Harness.
        yield* dispatch(Command.cases.RenameSession.make({ sessionId: S, title: "after" }));
        expect(harness.interrupts).toBe(0);
        expect((yield* session).turns[1]).toMatchObject({
          status: "working",
          interruptRequestedAt: null,
        });

        yield* dispatch(Command.cases.Interrupt.make({ sessionId: S, turnId: inFlight }));
        yield* asked(harness);
        expect((yield* session).turns[1]!.interruptRequestedAt).not.toBeNull();
        yield* settle(harness, pending);
      })
    );
  });

  test("an older Client's Stop, which names no Turn, stops the Turn in flight", async () => {
    const driver = makeFakeDriver("codex");

    await run(layerFor(driver), (_, pending) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);

        // As it arrives on the wire from a Client built before `turnId`.
        yield* dispatch(
          Schema.decodeUnknownSync(Schema.fromJsonString(Command))(
            `{"_tag":"Interrupt","sessionId":"${S}","force":false}`
          )
        );
        yield* asked(harness);
        expect((yield* session).turns[0]!.interruptRequestedAt).not.toBeNull();
        yield* settle(harness, pending);
      })
    );
  });

  test("an interrupt call that hangs doesn't hold the session: the next Turn runs", async () => {
    const driver = makeFakeDriver("claude", { interruptReply: Effect.never });

    await run(layerFor(driver), (clock, pending) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* asked(harness);
        yield* waitUntil(
          () => pending.size === 2,
          undefined,
          "Stop expiry and call timeout are armed"
        );
        yield* clock.adjust(GRACE);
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
    const driver = makeFakeDriver("codex");

    await run(layerFor(driver), (clock, pending) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* asked(harness);
        yield* waitUntil(() => pending.size > 0);
        yield* settle(harness, pending);
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId: S, prompt: "next", attachments: [] })
        );
        yield* waitUntil(() => harness.turns[1]?.prompt === "next");

        yield* clock.adjust(20);
        yield* interrupt;
        yield* asked(harness, 2);
        yield* waitUntil(() => pending.size > 0);
        yield* clock.adjust(Duration.toMillis(GRACE) - 20);
        expect((yield* session).turns[1]?.status).toBe("working");
        expect(harness.closed).toBe(false);

        yield* clock.adjust(20);
        const model = yield* waitFor((m) => m.sessions.get(S)?.session.state === "dormant");
        expect(model.sessions.get(S)!.turns.map((turn) => turn.status)).toEqual([
          "interrupted",
          "interrupted",
        ]);
        yield* waitUntil(() => harness.closed);
      })
    );
  });

  test("a second Stop of a continued Turn gets its own grace, not the first Stop's", async () => {
    const driver = makeFakeDriver("codex");

    await run(layerFor(driver), (clock, pending) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* asked(harness);
        yield* waitUntil(() => pending.size > 0);
        yield* settle(harness, pending);
        yield* dispatch(Command.cases.Continue.make({ sessionId: S }));
        yield* waitUntil(() => harness.turns.length === 2);

        yield* clock.adjust(20);
        yield* interrupt;
        yield* asked(harness, 2);
        yield* waitUntil(() => pending.size > 0);
        const again = (yield* session).turns[0]!.interruptRequestedAt!;
        yield* clock.adjust(Duration.toMillis(GRACE) - 20);
        expect((yield* session).turns[0]?.status).toBe("working");
        expect(harness.closed).toBe(false);

        yield* clock.adjust(20);

        const ended = (yield* waitFor(
          (m) => m.sessions.get(S)?.session.state === "dormant"
        )).sessions.get(S)!.turns;

        expect(ended).toHaveLength(1);
        expect(ended[0]).toMatchObject({ status: "interrupted", interruptRequestedAt: again });
        expect(Date.parse(ended[0]!.endedAt!) - Date.parse(again)).toBe(Duration.toMillis(GRACE));
      })
    );
  });

  test("InterruptRequested reaches only Clients that announced session.interrupt-requested", async () => {
    const driver = makeFakeDriver("codex", { onInterrupt: confirms });

    await run(layerFor(driver), () =>
      Effect.gen(function* () {
        yield* working(driver);
        yield* interrupt;
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

        const announced = yield* tagsFor(["session.interrupt-requested"]);
        const older = yield* tagsFor([]);

        expect(announced).toContain("InterruptRequested");
        expect(older).toContain("TurnEnded");
        expect(older).not.toContain("InterruptRequested");
      })
    );
  });
});

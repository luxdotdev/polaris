/** Stop through the Engine (README.md, "Stop"): the request is recorded, and a silent Harness is closed. */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Command } from "@polaris/protocol";
import { Deferred, Duration, Effect, Fiber, Struct } from "effect";
import { Engine } from "./Engine.ts";
import {
  confirms,
  dispatch,
  GRACE,
  interrupt,
  layerOn,
  run,
  S,
  session,
  tagsFor,
  working,
} from "./Engine.interrupt.testing.ts";
import {
  cid,
  engineLayer,
  type FakeDriver,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const layerFor = (driver: FakeDriver, interruptGrace: Duration.Input = GRACE) =>
  layerOn(makeFakes(), driver, interruptGrace);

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

    await run(
      layer,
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
        yield* waitFor(
          (m) => m.sessions.get(S)?.turns[0]?.status === "interrupted",
          1000,
          "admitted Stop expires after Client disconnect"
        );
        expect(harness.interrupts).toBe(1);
        yield* waitUntil(() => harness.closed);
      }).pipe(Effect.ensuring(Deferred.succeed(finish, undefined)))
    );
  });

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

    await run(
      layerFor(driver),
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* waitFor((m) => {
          const turn = m.sessions.get(S)?.turns[0];

          return turn?.endedAt != null || turn?.interruptUnconfirmedAt != null;
        });
        expect((yield* session).turns[0]).toMatchObject({ status: "working", endedAt: null });
        expect(harness.closed).toBe(false);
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
        yield* waitUntil(() => harness.turns[1]?.prompt === "next");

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

  test("a second Stop of a continued Turn gets its own grace, not the first Stop's", async () => {
    let asked = 0;
    const grace = Duration.millis(150);

    const driver = makeFakeDriver("codex", {
      onInterrupt: (harness) => (asked++ === 0 ? confirms(harness) : []),
    });

    await run(
      layerFor(driver, grace),
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        yield* dispatch(Command.cases.Continue.make({ sessionId: S }));
        yield* waitUntil(() => harness.turns.length === 2);

        // Most of the first Stop's grace passes before the same Turn is stopped again.
        yield* Effect.sleep(Duration.millis(50));
        yield* interrupt;
        const again = (yield* session).turns[0]!.interruptRequestedAt!;

        const ended = (yield* waitFor(
          (m) => m.sessions.get(S)?.session.state === "dormant",
          3000
        )).sessions.get(S)!.turns;

        expect(ended).toHaveLength(1);
        expect(ended[0]).toMatchObject({ status: "interrupted", interruptRequestedAt: again });
        expect(Date.parse(ended[0]!.endedAt!) - Date.parse(again)).toBeGreaterThanOrEqual(
          Duration.toMillis(grace)
        );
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

        const announced = yield* tagsFor(["session.interrupt-requested"]);
        const older = yield* tagsFor([]);

        expect(announced).toContain("InterruptRequested");
        expect(older).toContain("TurnEnded");
        expect(older).not.toContain("InterruptRequested");
      })
    );
  });
});

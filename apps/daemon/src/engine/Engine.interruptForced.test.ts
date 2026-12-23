/**
 * Stop on a Harness server that closing a session doesn't stop (README.md, "Stop"): the Turn
 * stays in flight and blocks the next, until the Harness ends it or the user forces Stop.
 */
import { describe, expect, test } from "bun:test";
import { Command, CommandRejected, type SessionId } from "@polaris/protocol";
import { Clock, Duration, Effect, Latch, Layer, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { Engine } from "./Engine.ts";
import {
  confirms,
  dispatch,
  force,
  GRACE,
  interrupt,
  layerOn,
  OTHER,
  S,
  send,
  session,
  tagsFor,
  working as startWorking,
} from "./Engine.interrupt.testing.ts";
import { child, commandTask, setup, tighten, worker } from "./subagentBackground.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { HarnessError, HarnessEvent, type HarnessRestart } from "../harness/HarnessDriver.ts";
import { type FakeDriver, makeFakeDriver, makeFakes, waitFor, waitUntil } from "./testing.ts";

const layerFor = (driver: FakeDriver) => layerOn(makeFakes(), driver, GRACE);

type Env = Engine | EventStore;

const run = <A, E>(
  layer: Layer.Layer<Env>,
  scenario: (
    expire: Effect.Effect<void>,
    pending: Set<symbol>,
    clock: TestClock.TestClock
  ) => Effect.Effect<A, E, Env>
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

        const expire = waitUntil(() => pending.size > 0, undefined, "Stop grace is armed").pipe(
          Effect.andThen(clock.adjust(GRACE))
        );

        return yield* scenario(expire, pending, clock).pipe(
          Effect.provide(layer.pipe(Layer.provide(Layer.succeed(Clock.Clock)(observed)))),
          Effect.provideService(Clock.Clock, observed)
        );
      })
    )
  );

const working = Effect.fnUntraced(function* (driver: FakeDriver, id: SessionId = S) {
  yield* startWorking(driver, id);
  yield* waitUntil(() => driver.latest(id)?.turns.length === 1);

  return driver.latest(id)!;
});

describe("Stop on a shared Harness server", () => {
  test("on a server that closing doesn't stop, the Turn stays in flight and blocks the next", async () => {
    const driver = makeFakeDriver("codex", { sharedServer: () => true });

    await run(layerFor(driver), (expire, pending, clock) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;
        yield* expire;

        const model = yield* waitFor(
          (m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null
        );

        expect(model.sessions.get(S)!.session.state).toBe("working");
        expect(model.sessions.get(S)!.turns[0]).toMatchObject({ status: "working", endedAt: null });

        const refused = yield* Effect.flip(send(S, "next"));
        expect(refused).toBeInstanceOf(CommandRejected);
        expect(
          yield* Effect.flip(
            dispatch(Command.cases.ArchiveSession.make({ sessionId: S, deleteMergedBranch: false }))
          )
        ).toBeInstanceOf(CommandRejected);

        // A Stop again asks the Harness again, and still nothing ends or closes.
        yield* interrupt;
        yield* waitUntil(() => harness.interrupts === 2);
        // A mode handoff runs in the same lane after the second Stop releases it.
        yield* dispatch(
          Command.cases.SetPermissionMode.make({ sessionId: S, permissionMode: "auto" })
        );
        yield* waitUntil(() => harness.modes.includes("auto"));
        expect(pending.size).toBe(0);
        yield* clock.adjust(Duration.times(GRACE, 3));
        expect(harness.closed).toBe(false);
        expect(driver.server.restarts).toBe(0);
        expect((yield* session).turns[0]).toMatchObject({ status: "working" });

        // The work was only slow to stop: the Harness ending the Turn frees the session.
        harness.emit(...confirms(harness));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        yield* send(S, "next");
        yield* waitUntil(() => harness.turns.at(-1)?.prompt === "next");
      })
    );
  });

  test("a forced Stop restarts the server: the Turn ends, and the session beside it resumes", async () => {
    const driver = makeFakeDriver("codex", { sharedServer: () => true });

    await run(layerFor(driver), (expire) =>
      Effect.gen(function* () {
        const harness = yield* working(driver);
        const beside = yield* working(driver, OTHER);

        // Force is for a Turn that didn't stop: not before a Stop, nor inside its grace.
        expect(yield* Effect.flip(force)).toBeInstanceOf(CommandRejected);
        yield* interrupt;
        expect(yield* Effect.flip(force)).toBeInstanceOf(CommandRejected);
        yield* expire;
        yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null);
        expect(driver.server.restarts).toBe(0);

        yield* force;

        const model = yield* waitFor(
          (m) =>
            m.sessions.get(S)?.session.state === "dormant" &&
            m.sessions.get(OTHER)?.session.state === "needs-you"
        );

        expect(driver.server.restarts).toBe(1);
        expect(model.sessions.get(S)!.turns[0]).toMatchObject({ status: "interrupted" });
        // The Turn beside it went with the server: the user is told, and it is theirs to continue.
        expect(model.sessions.get(OTHER)!.turns[0]).toMatchObject({ status: "interrupted" });
        yield* waitUntil(() => harness.closed && beside.closed);

        yield* dispatch(Command.cases.Continue.make({ sessionId: OTHER }));
        yield* waitFor((m) => m.sessions.get(OTHER)?.session.state === "working");
        yield* send(S, "after the restart");
        yield* waitUntil(() => driver.latest(S)?.turns.at(-1)?.prompt === "after the restart");
        expect(driver.sessions).toHaveLength(4);
      })
    );
  });

  test.each([false, true])(
    "a confirmed owner Stop releases a peer child's fence only on its own generation (replaced: %s)",
    async (replaced) => {
      const { fake, start } = setup({ endChildTurn: false });
      const began = Latch.makeUnsafe(false);
      const finish = Latch.makeUnsafe(false);
      let peerOwner = fake.server;

      const driver: FakeDriver = {
        ...fake,
        driver: {
          ...fake.driver,
          open: (options) =>
            fake.driver.open(options).pipe(
              Effect.map((session) => ({
                ...session,
                restartServer: () => ({
                  owner: options.sessionId === child ? peerOwner : fake.server,
                  stop: began.open.pipe(Effect.andThen(finish.await), Effect.as(true)),
                }),
              }))
            ),
        },
      };

      await run(layerFor(driver), (expire) =>
        Effect.gen(function* () {
          const harness = yield* start;
          yield* working(driver);
          yield* dispatch(tighten);
          yield* waitFor((m) => m.sessions.get(child)?.session.subagent?.stopPending === true);
          yield* interrupt;
          yield* expire;
          yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null);
          yield* force;
          yield* began.await;

          if (replaced) peerOwner = { restarts: 0 };
          yield* finish.open;
          yield* waitFor((m) => m.sessions.get(S)?.session.state === "dormant");
          // A child-lane handoff after recovery observes the surviving attachment, if any.

          if (replaced) {
            const before = harness.interrupts;
            yield* dispatch(Command.cases.Interrupt.make({ sessionId: child }));
            yield* waitUntil(() => harness.interrupts > before || harness.closed);
          } else yield* waitFor((m) => m.sessions.get(child)?.session.state === "needs-you");
          const store = yield* EventStore;
          const record = (yield* store.model).sessions.get(child)!;
          expect(record.session.subagent?.stopPending === true).toBe(replaced);
          expect(record.session.backgroundTasks).toEqual(replaced ? [commandTask] : []);
          expect(record.subagents.has(worker)).toBe(replaced);
          expect(record.turns[0]?.status).toBe(replaced ? "working" : "interrupted");
        }).pipe(Effect.ensuring(finish.open))
      );
    }
  );

  test.each([
    ["has no server of its own to restart", undefined],
    ["doesn't confirm the restart", Effect.succeed(false)],
    ["fails the restart", new HarnessError({ harness: "codex", message: "it won't die" })],
  ] satisfies ReadonlyArray<[string, HarnessRestart["stop"] | undefined]>)(
    "a forced Stop on a Harness that %s says so on the Turn, which stays in flight",
    async (_, stop) => {
      const fake = makeFakeDriver("codex", { sharedServer: () => true });

      const driver: FakeDriver = {
        ...fake,
        driver: {
          ...fake.driver,
          open: (options) =>
            fake.driver.open(options).pipe(
              Effect.map((session) => ({
                ...session,
                restartServer: () => stop && { owner: fake.server, stop },
              }))
            ),
        },
      };

      await run(layerFor(driver), (expire) =>
        Effect.gen(function* () {
          const harness = yield* working(driver);
          const store = yield* EventStore;

          const errors = Effect.gen(function* () {
            const events = yield* store.readEvents({
              after: 0,
              upTo: (yield* store.model).sequence,
              sessionId: S,
            });

            return events.flatMap(({ event }) =>
              Predicate.isTagged(event, "TurnItemCompleted") &&
              Predicate.isTagged(event.item, "Error")
                ? [{ turnId: event.turnId, message: event.item.message }]
                : []
            );
          });

          yield* interrupt;
          yield* expire;
          yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null);
          expect(yield* errors).toEqual([]);

          yield* force;
          // The session's next command runs after the forced Stop's reactor.
          yield* interrupt;
          yield* waitUntil(() => harness.interrupts === 2);

          expect(yield* errors).toEqual([
            {
              turnId: harness.turns[0]!.turnId,
              message:
                "Couldn't restart the Codex server, so this turn is still working. Stop that server yourself to end it.",
            },
          ]);
          expect((yield* session).turns[0]).toMatchObject({ status: "working", endedAt: null });
          expect((yield* session).session.state).toBe("working");

          // The attachment is live again: the Harness ending the Turn still frees the session.
          harness.emit(...confirms(harness));
          yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        })
      );
    }
  );

  test("a peer child disconnected before Force Stop is released when its shared owner confirms exit", async () => {
    const { fake, start } = setup({ endChildTurn: false });
    await run(layerFor(fake), (expire) =>
      Effect.gen(function* () {
        const harness = yield* start;
        yield* working(fake);
        harness.emit(HarnessEvent.Exited({ error: "Disconnected" }));
        const detached = yield* waitFor((m) => m.sessions.get(child)?.session.state === "failed");
        expect(detached.sessions.get(child)?.session.subagent?.stopPending).toBe(true);
        yield* waitUntil(() => harness.closed);
        yield* interrupt;
        yield* expire;
        yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null);
        yield* force;

        const cleared = yield* waitFor(
          (m) => m.sessions.get(child)?.session.subagent?.stopPending === false
        );

        expect(cleared.sessions.get(child)?.session.state).toBe("failed");
        expect(fake.server.restarts).toBe(1);
      })
    );
  });

  test.each(["missing", "unconfirmed"])(
    "forcing a pending child Stop with a %s restart owner keeps its Turn, roster and attachment",
    async (mode) => {
      const { fake, start } = setup({ endChildTurn: false });
      const { kind, capabilities, probe, open } = fake.driver;

      const driver = {
        ...fake,
        driver: {
          kind,
          capabilities,
          probe,
          open: (options: Parameters<typeof open>[0]) =>
            open(options).pipe(
              Effect.map((session) => ({
                ...session,
                restartServer:
                  mode === "missing"
                    ? undefined
                    : () => ({ owner: fake.server, stop: Effect.succeed(false) }),
              }))
            ),
        },
      };

      await run(layerFor(driver), (expire) =>
        Effect.gen(function* () {
          const harness = yield* start;
          const store = yield* EventStore;
          yield* dispatch(tighten);
          yield* expire;
          yield* waitFor((m) => m.sessions.get(child)?.turns[0]?.interruptUnconfirmedAt != null);
          const before = harness.interrupts;
          yield* dispatch(Command.cases.Interrupt.make({ sessionId: child, force: true }));
          // A subsequent interrupt in the same lane proves the force has finished.
          yield* dispatch(Command.cases.Interrupt.make({ sessionId: child })).pipe(Effect.ignore);
          yield* waitUntil(() => harness.closed || harness.interrupts > before);
          const record = (yield* store.model).sessions.get(child)!;
          expect(record.session.subagent?.stopPending).toBe(true);
          expect(record.turns[0]?.status).toBe("working");
          expect(record.session.backgroundTasks).toEqual([commandTask]);
          expect(record.subagents.has(worker)).toBe(true);
          expect(harness.closed).toBe(false);
        })
      );
    }
  );

  test("InterruptUnconfirmed is held from Clients that didn't announce it too", async () => {
    const driver = makeFakeDriver("codex", { sharedServer: () => true });

    await run(layerFor(driver), (expire) =>
      Effect.gen(function* () {
        yield* working(driver);
        yield* interrupt;
        yield* expire;
        yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null);

        expect(yield* tagsFor(["session.interrupt-requested"])).toContain("InterruptUnconfirmed");
        expect(yield* tagsFor([])).not.toContain("InterruptUnconfirmed");
      })
    );
  });
});

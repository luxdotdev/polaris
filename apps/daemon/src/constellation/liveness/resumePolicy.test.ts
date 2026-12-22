import { expect, test } from "bun:test";
import { Command, CommandId, ConstellationId, SessionId } from "@polaris/protocol";
import { Clock, Deferred, Effect, Exit, Scope } from "effect";
import { TestClock } from "effect/testing";
import { LEAD } from "../../engine/constellation.testing.ts";
import { CONTINUE_PROMPT } from "../../engine/decider.ts";
import { Engine } from "../../engine/Engine.ts";
import { EventStore } from "../../store/EventStore.ts";
import { paired } from "./quota.testing.ts";
import {
  fixture,
  fixtureWith,
  type Fixture,
  openTurn,
  ownerCommand,
  plan,
  RESET_MS,
  run,
  runScheduled,
  seed,
} from "./resume.testing.ts";

const continues = (f: Fixture) =>
  f.driver.sessions.flatMap(({ turns }) =>
    turns.filter(({ prompt }) => prompt === CONTINUE_PROMPT)
  );

const reconcile = Effect.flatMap(Engine, (engine) => engine.refreshLimitResumes ?? Effect.void);

test("an expired reset report preserves the hold with an unknown reset", () =>
  run((f) =>
    Effect.gen(function* () {
      yield* seed(LEAD);
      yield* plan(paired);
      const turnId = yield* openTurn(f, LEAD);
      yield* f.clock.adjust(RESET_MS + 1);
      const held = yield* f.holdLimit(LEAD, turnId);
      expect(held.sessions.get(LEAD)?.session.limitResetsAt).toBeNull();
      yield* reconcile;
      expect(f.sleepScheduled(30_000)).toBe(false);
      yield* f.clock.adjust(RESET_MS);
      expect(continues(f)).toHaveLength(0);
      yield* ownerCommand(Command.cases.Continue.make({ sessionId: LEAD }));
      yield* f.awaitSend(LEAD, 2);
      expect(continues(f)[0]?.turnId).toBe(turnId);
    })
  ));

test("a shared reset limits concurrent Harness handoffs and drains the remaining seats", () => {
  const release = Deferred.makeUnsafe<void>();
  let started = 0;
  const seats = ["first", "second", "third", "fourth"];

  return runScheduled(
    ({ prompt }) =>
      prompt !== CONTINUE_PROMPT
        ? Effect.void
        : Effect.sync(() => {
            started++;
          }).pipe(Effect.andThen(Deferred.await(release))),
    async (f, step, advance) => {
      await step(
        Effect.gen(function* () {
          for (const name of seats) {
            const sessionId = SessionId.make(name);
            yield* seed(sessionId);
            yield* plan(paired, sessionId, ConstellationId.make(name));
            const turnId = yield* openTurn(f, sessionId);
            yield* f.holdLimit(sessionId, turnId);
          }

          yield* reconcile;
        })
      );
      await advance(0);
      await advance(RESET_MS);
      expect(started).toBe(2);
      await step(Deferred.succeed(release, undefined));
      await advance(0);
      expect(continues(f)).toHaveLength(seats.length);
    }
  );
});

const handoff = () => {
  const entered = Deferred.makeUnsafe<void>();
  const canceled = Deferred.makeUnsafe<void>();
  const reply = Deferred.makeUnsafe<void>();

  const beforeSend = ({ prompt }: { prompt: string }) =>
    prompt === CONTINUE_PROMPT
      ? Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(reply)),
          Effect.onInterrupt(() => Deferred.succeed(canceled, undefined))
        )
      : Effect.void;

  const expectCanceledAtDeadline = (f: Fixture) =>
    Effect.gen(function* () {
      yield* f.awaitSleep(RESET_MS);
      yield* f.clock.adjust(RESET_MS);
      yield* Deferred.await(entered);
      yield* f.awaitSleep(120_000);
      yield* f.clock.adjust("119999 millis");
      expect(yield* Deferred.isDone(canceled)).toBe(false);
      yield* f.clock.adjust("1 millis");
      yield* Deferred.await(canceled);
      yield* Deferred.succeed(reply, undefined);
      expect(continues(f)).toHaveLength(0);
    });

  return { beforeSend, expectCanceledAtDeadline };
};

test("an automatic Continue cancels its local Harness handoff at the deadline", () => {
  const { beforeSend, expectCanceledAtDeadline } = handoff();

  return run(
    (f) =>
      Effect.gen(function* () {
        yield* seed(LEAD);
        yield* plan(paired);
        const turnId = yield* openTurn(f, LEAD);
        yield* f.holdLimit(LEAD, turnId);
        yield* reconcile;
        yield* expectCanceledAtDeadline(f);
      }),
    undefined,
    beforeSend
  );
});

// After a restart only the caller's refresh arms the timer; its deadline still runs on the Engine's clock.
test("a reset timer armed by a caller's refresh keeps the handoff deadline on the Engine's clock", () => {
  const { beforeSend, expectCanceledAtDeadline } = handoff();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixtureWith(undefined, beforeSend);
        const first = yield* Scope.fork(yield* Scope.Scope);

        yield* Effect.gen(function* () {
          yield* seed(LEAD);
          yield* plan(paired);
          yield* f.holdLimit(LEAD, yield* openTurn(f, LEAD));
        }).pipe(Effect.provide(yield* Scope.provide(f.build, first)));

        yield* Scope.close(first, Exit.void);
        const callerClock = yield* TestClock.make();
        yield* Effect.gen(function* () {
          yield* reconcile.pipe(Effect.provideService(Clock.Clock, callerClock));
          yield* expectCanceledAtDeadline(f);
          expect(yield* callerClock.currentTimeMillis).toBe(0);
        }).pipe(Effect.provide(yield* f.build));
      })
    )
  );
});

const closeReset = (f: Fixture) =>
  Effect.map(f.clock.currentTimeMillis, (ms) => new Date(ms + 5_000).toISOString());

test("nearby resets back off and the Turn's automatic budget survives a Daemon restart", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture;
        const first = yield* Scope.fork(yield* Scope.Scope);
        const engine = yield* Scope.provide(f.build, first);

        const turnId = yield* Effect.gen(function* () {
          yield* seed(LEAD);
          yield* plan(paired);
          const id = yield* openTurn(f, LEAD);

          for (const [index, delay] of [30_000, 60_000, 120_000].entries()) {
            yield* f.holdLimit(LEAD, id, yield* closeReset(f));
            yield* reconcile;
            yield* f.awaitSleep(delay);
            yield* f.clock.adjust(delay - 1);
            expect(continues(f)).toHaveLength(index);
            yield* f.clock.adjust(1);
            yield* f.awaitSend(LEAD, index + 2);
          }

          yield* f.holdLimit(LEAD, id, yield* closeReset(f));

          return id;
        }).pipe(Effect.provide(engine));

        yield* Scope.close(first, Exit.void);
        yield* Effect.gen(function* () {
          yield* reconcile;
          expect(f.sleepScheduled(240_000)).toBe(false);
          yield* f.clock.adjust(300_000);
          const store = yield* EventStore;
          expect((yield* store.model).sessions.get(LEAD)?.session.state).toBe("limited");
          expect(continues(f)).toHaveLength(3);
          yield* ownerCommand(Command.cases.Continue.make({ sessionId: LEAD }));
          yield* f.awaitSend(LEAD, 5);
          expect(continues(f).map((turn) => turn.turnId)).toEqual([turnId, turnId, turnId, turnId]);
        }).pipe(Effect.provide(yield* f.build));
      })
    )
  ));

test.each([
  "resume-at-reset:namespace-test",
  "internal-example:start",
  "internal-example:startup-failed",
])("Client commands cannot write to the Daemon receipt namespace (%s)", (id) =>
  run(() =>
    Effect.gen(function* () {
      yield* seed(LEAD);
      const engine = yield* Engine;
      const store = yield* EventStore;
      const commandId = CommandId.make(id);
      const command = Command.cases.SetResumeAtReset.make({ sessionId: LEAD, resumeAtReset: true });

      const refused = yield* Effect.flip(
        engine.dispatch({ commandId, command, deviceLabel: "test" })
      );

      expect(refused).toMatchObject({ reason: "This command id is reserved" });

      const rejectedWrite = yield* Effect.flip(
        store.commit({ commandId, decide: () => Effect.succeed([]) })
      );

      expect(rejectedWrite.message).toContain("reserved id");
      expect(yield* store.hasCommandReceipt(commandId)).toBe(false);
      expect((yield* store.model).sessions.get(LEAD)?.session.resumeAtReset).toBe(false);
    })
  )
);

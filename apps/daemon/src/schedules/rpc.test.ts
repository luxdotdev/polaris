import { expect, test } from "bun:test";
import {
  ScheduleId,
  ScheduleRpcs,
  ScheduleRule,
  ScheduleTarget,
  ScheduleTimeReaderUnavailable,
  ScheduleTimeReading,
  ScheduleUnknown,
  SessionId,
  Starter,
  Unsupported,
  WorkspaceId,
} from "@polaris/protocol";
import { Clock, Effect, Layer, Predicate, type Scope, Stream } from "effect";
import { RpcMiddleware, RpcTest } from "effect/rpc";
import { Availability } from "../harness/availability/Availability.ts";
import { type Actor, ConnectionActor, userActor } from "../transport/actor.ts";
import { scheduleDefaults, scheduleHandlersLive, ScheduleRpcHandlers } from "./rpc.ts";
import { testClock } from "./live.testing.ts";
import { command, schedulesTest, scheduleTimeReaderTest } from "./testing.ts";
import { ScheduleTimeReader, type ScheduleWords } from "./timeReader.ts";

class Caller extends RpcMiddleware.Service<Caller>()("test/ScheduleCaller") {}

/** A client whose connection is `actor`'s, as the transport marks it from peer credentials. */
const client = RpcTest.makeClient(ScheduleRpcs.middleware(Caller));

const as = (actor: () => Actor) =>
  Layer.succeed(
    Caller,
    Caller.of((effect, { client: connection }) => {
      connection.annotate(ConnectionActor, actor());

      return effect;
    })
  );

const workspaceId = WorkspaceId.make("w-webapp");

const sundays = ScheduleRule.cases.Cron.make({ expression: "0 12 * * 0" });

const input = (id: string, session = "maker") => ({
  scheduleId: ScheduleId.make(id),
  workspaceId,
  message: "Triage the new issues",
  rule: sundays,
  zone: "America/New_York",
  target: ScheduleTarget.cases.OwnSession.make({ sessionId: SessionId.make(session) }),
  commandId: command(),
});

const agent = (id: string): Actor => ({ kind: "agentSession", sessionId: SessionId.make(id) });

const noHarness = Layer.succeed(Availability)(
  Availability.of({ get: () => Effect.die("a model was asked"), changes: Stream.empty })
);

const run = <A, E, R>(effect: Effect.Effect<A, E, R | Scope.Scope>, layer: Layer.Layer<R>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(layer)));

const fixedNow = "2026-12-10T15:00:00.000Z";

const runAtFixedTime = <A, E, R>(
  effect: Effect.Effect<A, E, R | Scope.Scope>,
  layer: Layer.Layer<R>
) => {
  const clock = testClock();

  return run(
    clock
      .setTime(Date.parse(fixedNow))
      .pipe(Effect.andThen(effect), Effect.provideService(Clock.Clock, clock)),
    layer
  );
};

const inMemory = () =>
  ScheduleRpcHandlers.pipe(Layer.provide(Layer.merge(schedulesTest(), scheduleTimeReaderTest({}))));

test("until the scheduler exists every command is Unsupported, and reading words says why", () =>
  run(
    Effect.gen(function* () {
      const call = yield* client;
      const one = { scheduleId: ScheduleId.make("a"), commandId: command() };
      const unsupported = new Unsupported({ capability: "schedules" });

      const calls: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
        call["schedules.create"](input("a")),
        call["schedules.change"]({ ...one, message: "Later" }),
        call["schedules.pause"](one),
        call["schedules.resume"](one),
        call["schedules.cancel"](one),
        call["schedules.runNow"](one),
        call["schedules.list"]({}),
      ];

      for (const each of calls) expect(yield* Effect.flip(each)).toEqual(unsupported);

      expect(
        yield* Effect.flip(call["schedules.readTime"]({ words: "tomorrow at 9", zone: "UTC" }))
      ).toBeInstanceOf(ScheduleTimeReaderUnavailable);
    }),
    Layer.merge(
      scheduleDefaults,
      as(() => userActor)
    )
  ));

test("the Daemon's handlers answer even when the Unsupported defaults are built beside them", () =>
  run(
    Effect.gen(function* () {
      const call = yield* client;

      expect((yield* call["schedules.create"](input("a"))).id).toBe(ScheduleId.make("a"));
    }),
    Layer.mergeAll(
      scheduleDefaults,
      scheduleHandlersLive.pipe(Layer.provide(Layer.merge(schedulesTest(), noHarness))),
      as(() => userActor)
    )
  ));

test("a Schedule belongs to the connection that made it: another agent can't see or cancel it", () => {
  let actor: Actor = agent("maker");

  return run(
    Effect.gen(function* () {
      const call = yield* client;
      const made = yield* call["schedules.create"](input("a"));

      expect(made.creator).toEqual(
        Starter.cases.AgentSession.make({ sessionId: SessionId.make("maker") })
      );

      actor = agent("stranger");
      expect((yield* call["schedules.list"]({})).schedules).toEqual([]);
      expect(
        yield* Effect.flip(call["schedules.cancel"]({ scheduleId: made.id, commandId: command() }))
      ).toBeInstanceOf(ScheduleUnknown);

      actor = userActor;
      expect((yield* call["schedules.list"]({ workspaceId })).schedules).toEqual([made]);
      yield* call["schedules.cancel"]({ scheduleId: made.id, commandId: command() });
      expect((yield* call["schedules.list"]({})).schedules).toEqual([]);
    }),
    Layer.merge(
      inMemory(),
      as(() => actor)
    )
  );
});

test("a change reaches the Schedule named and alters only what it names", () =>
  run(
    Effect.gen(function* () {
      const call = yield* client;
      const first = yield* call["schedules.create"](input("a"));
      const second = yield* call["schedules.create"](input("b"));

      const changed = yield* call["schedules.change"]({
        scheduleId: second.id,
        commandId: command(),
        message: "Check the deploy",
      });

      expect(changed).toMatchObject({ id: second.id, shortId: "s2", message: "Check the deploy" });
      expect(changed.rule).toEqual(sundays);
      expect((yield* call["schedules.list"]({})).schedules[0]).toEqual(first);
    }),
    Layer.merge(
      inMemory(),
      as(() => userActor)
    )
  ));

test("reading words hands the reader the words, the zone and the Daemon's clock", () => {
  const asked: Array<ScheduleWords> = [];

  const reader = Layer.succeed(
    ScheduleTimeReader,
    ScheduleTimeReader.of({
      read: (words) => {
        asked.push(words);

        return Effect.succeed(ScheduleTimeReading.cases.Unreadable.make({}));
      },
    })
  );

  return runAtFixedTime(
    Effect.gen(function* () {
      const call = yield* client;

      const reading = yield* call["schedules.readTime"]({
        words: "soonish",
        zone: "Europe/Berlin",
      });

      expect(reading).toEqual(ScheduleTimeReading.cases.Unreadable.make({}));
      expect(asked).toEqual([{ words: "soonish", zone: "Europe/Berlin", now: fixedNow }]);
    }),
    Layer.merge(
      ScheduleRpcHandlers.pipe(Layer.provide(Layer.merge(schedulesTest(), reader))),
      as(() => userActor)
    )
  );
});

test("the Daemon's handlers read common words in code, with no Harness asked", () => {
  // Asking which Harness is ready fails the test: words like these never reach a model.
  return runAtFixedTime(
    Effect.gen(function* () {
      const call = yield* client;

      const reading = yield* call["schedules.readTime"]({
        words: "every sunday at noon",
        zone: "America/New_York",
      });

      expect(Predicate.isTagged(reading, "Read")).toBe(true);
      expect(reading).toMatchObject({
        rule: sundays,
        zone: "America/New_York",
        nextFiringAt: "2026-12-13T17:00:00.000Z",
      });
    }),
    Layer.merge(
      scheduleHandlersLive.pipe(Layer.provide(Layer.merge(schedulesTest(), noHarness))),
      as(() => userActor)
    )
  );
});

// V-319: any connection that reached the RPC could start model jobs on the user's plan.
test("an agent's connection can't read words; the reader is never asked", () => {
  const asked: Array<ScheduleWords> = [];

  const reader = Layer.succeed(
    ScheduleTimeReader,
    ScheduleTimeReader.of({
      read: (words) => {
        asked.push(words);

        return Effect.succeed(ScheduleTimeReading.cases.Unreadable.make({}));
      },
    })
  );

  return run(
    Effect.gen(function* () {
      const call = yield* client;

      const refused = yield* Effect.flip(
        call["schedules.readTime"]({ words: "when the moon is full", zone: "UTC" })
      );

      expect(refused._tag).toBe("NotGranted");
      expect(asked).toHaveLength(0);
    }),
    Layer.merge(
      ScheduleRpcHandlers.pipe(Layer.provide(Layer.merge(schedulesTest(), reader))),
      as(() => agent("maker"))
    )
  );
});

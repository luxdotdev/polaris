/** The time reader's first load fails: its cause is logged, and the next words load it again. */
import { expect, mock, test } from "bun:test";
import { ScheduleRpcs, ScheduleTimeReaderUnavailable } from "@polaris/protocol";
import { Effect, Layer, Logger, Predicate, Stream } from "effect";
import { RpcMiddleware, RpcTest } from "effect/rpc";
import { Availability } from "../harness/availability/Availability.ts";
import { ConnectionActor, userActor } from "../transport/actor.ts";
import { scheduleHandlersLive } from "./rpc.ts";
import { schedulesTest } from "./testing.ts";
import { scheduleTimeReaderLive } from "./timeReader/service.ts";

const live = scheduleTimeReaderLive;

let failures = 0;

await mock.module("./timeReader/service.ts", () => ({
  scheduleTimeReaderLive: (...args: Parameters<typeof live>) => {
    if (failures-- > 0) throw new Error("EMFILE: too many open files");

    return live(...args);
  },
}));

class Caller extends RpcMiddleware.Service<Caller>()("test/ScheduleLoadCaller") {}

const asUser = Layer.succeed(
  Caller,
  Caller.of((effect, { client }) => {
    client.annotate(ConnectionActor, userActor);

    return effect;
  })
);

const noHarness = Layer.succeed(Availability)(
  Availability.of({ get: () => Effect.die("a model was asked"), changes: Stream.empty })
);

test("a failed load of the time reader logs its cause, and the next words are read", async () => {
  failures = 1;
  const logs: Array<string> = [];
  const logger = Logger.make((entry) => logs.push(Logger.formatSimple.log(entry)));

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const call = yield* RpcTest.makeClient(ScheduleRpcs.middleware(Caller));
        const read = call["schedules.readTime"]({ words: "every sunday at noon", zone: "UTC" });

        expect(yield* Effect.flip(read)).toEqual(
          new ScheduleTimeReaderUnavailable({ message: "Could not load the Schedule time reader." })
        );
        expect(logs.join("\n")).toContain("EMFILE: too many open files");
        expect(Predicate.isTagged(yield* read, "Read")).toBe(true);
      })
    ).pipe(
      Effect.provide(
        Layer.merge(
          scheduleHandlersLive.pipe(Layer.provide(Layer.merge(schedulesTest(), noHarness))),
          asUser
        )
      ),
      Effect.provideService(Logger.CurrentLoggers, new Set([logger]))
    )
  );
});

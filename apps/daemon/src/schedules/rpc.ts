/** `schedules.*` over the wire: each handler names the caller and hands on to the services. */
import {
  NotGranted,
  ScheduleRpcs,
  ScheduleTimeReaderUnavailable,
  type ScheduleTooOften,
} from "@polaris/protocol";
import { Context, DateTime, Effect, Layer } from "effect";
import type { Rpc } from "effect/rpc";
import { type Actor, actorOf } from "../transport/actor.ts";
import { cacheScopedBuild } from "../transport/lazyBuild.ts";
import { ConnectionBlobs } from "../transport/rpcs.ts";
import { Schedules } from "./service.ts";
import { ScheduleTimeReader } from "./timeReader.ts";
import type { scheduleTimeReaderLive } from "./timeReader/service.ts";

/** Reads the caller when the call runs, so it is the one the connection's middleware has set. */
const by = <A, E>(client: Rpc.ServerClient, run: (actor: Actor) => Effect.Effect<A, E>) =>
  Effect.suspend(() => run(actorOf(client)));

export const ScheduleRpcHandlers = ScheduleRpcs.middleware(ConnectionBlobs).toLayer(
  Effect.gen(function* () {
    const schedules = yield* Schedules;
    const reader = yield* ScheduleTimeReader;

    return {
      "schedules.create": ({ commandId, ...input }, { client }) =>
        by(client, (actor) => schedules.create(input, actor, commandId)),
      "schedules.change": ({ scheduleId, commandId, ...change }, { client }) =>
        by(client, (actor) => schedules.change(scheduleId, change, actor, commandId)),
      "schedules.pause": ({ scheduleId, commandId }, { client }) =>
        by(client, (actor) => schedules.pause(scheduleId, actor, commandId)),
      "schedules.resume": ({ scheduleId, commandId }, { client }) =>
        by(client, (actor) => schedules.resume(scheduleId, actor, commandId)),
      "schedules.cancel": ({ scheduleId, commandId }, { client }) =>
        by(client, (actor) => schedules.cancel(scheduleId, actor, commandId)),
      "schedules.runNow": ({ scheduleId, commandId }, { client }) =>
        by(client, (actor) => schedules.runNow(scheduleId, actor, commandId)),
      "schedules.list": (filter, { client }) =>
        by(client, (actor) => schedules.list(filter, actor)),
      // Only the user's Clients read words: each may start a model job on the user's plan.
      "schedules.readTime": ({ words, zone }, { client }) =>
        by(client, (actor) =>
          actor.kind === "user"
            ? Effect.flatMap(DateTime.now, (now) =>
                reader.read({ words, zone, now: DateTime.formatIso(now) })
              )
            : Effect.fail<NotGranted | ScheduleTimeReaderUnavailable | ScheduleTooOften>(
                new NotGranted({
                  what: "schedules.readTime",
                  needed: null,
                  reason: "Only the user's Clients read a Schedule's time from words.",
                })
              )
        ),
    };
  })
);

/** What the Daemon serves until the scheduler and the time reader exist: `Unsupported`. */
// Fresh: layers memoize by reference, so the live handlers would otherwise reuse these.
export const scheduleDefaults = Layer.fresh(ScheduleRpcHandlers).pipe(
  Layer.provide(Layer.merge(Schedules.layerUnavailable, ScheduleTimeReader.layerUnavailable))
);

/** Loads the time reader on first use; a test provides a load that fails. */
export const TimeReaderModule = Context.Reference("polaris/ScheduleTimeReaderModule", {
  defaultValue: () => () => import("./timeReader/service.ts"),
});

const lazyTimeReader = Layer.fromBuild((memoMap, scope) =>
  Effect.gen(function* () {
    const context =
      yield* Effect.context<Layer.Services<ReturnType<typeof scheduleTimeReaderLive>>>();

    const loadModule = yield* TimeReaderModule;

    const unavailable = () =>
      new ScheduleTimeReaderUnavailable({ message: "Could not load the Schedule time reader." });

    const load = yield* cacheScopedBuild(scope, (attempt) =>
      Effect.gen(function* () {
        const { scheduleTimeReaderLive } = yield* Effect.tryPromise({
          try: loadModule,
          catch: (cause) => cause,
        });

        const built = yield* Layer.buildWithMemoMap(
          scheduleTimeReaderLive(),
          memoMap,
          attempt
        ).pipe(Effect.provide(context));

        return Context.get(built, ScheduleTimeReader);
      }).pipe(
        Effect.tapCause((cause) => Effect.logWarning("loading the Schedule time reader", cause)),
        Effect.catchCause(() => Effect.fail(unavailable()))
      )
    );

    return Context.make(ScheduleTimeReader, {
      read: (input) => Effect.flatMap(load, (reader) => reader.read(input)),
    });
  })
);

/** Only reading words needs the time reader; the scheduler starts with the Daemon. */
export const scheduleHandlersLive = Layer.fresh(ScheduleRpcHandlers).pipe(
  Layer.provide(lazyTimeReader)
);

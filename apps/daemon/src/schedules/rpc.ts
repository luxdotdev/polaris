/** `schedules.*` over the wire: each handler names the caller and hands on to the services. */
import {
  NotGranted,
  ScheduleRpcs,
  type ScheduleTimeReaderUnavailable,
  type ScheduleTooOften,
} from "@polaris/protocol";
import { DateTime, Effect, Layer } from "effect";
import type { Rpc } from "effect/rpc";
import { type Actor, actorOf } from "../transport/actor.ts";
import { ConnectionBlobs } from "../transport/rpcs.ts";
import { Schedules } from "./service.ts";
import { ScheduleTimeReader } from "./timeReader.ts";
import { scheduleTimeReaderLive } from "./timeReader/index.ts";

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

/** The Daemon's handlers: N1's live time reader, over the `Schedules` that `transport/serve.ts` gives. */
export const scheduleHandlersLive = Layer.fresh(ScheduleRpcHandlers).pipe(
  Layer.provide(scheduleTimeReaderLive())
);

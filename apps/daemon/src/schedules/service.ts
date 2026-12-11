/** Schedules as the rest of the Daemon calls them (ADR 0145): the RPCs and the MCP tools go through here. */
import {
  type CommandId,
  type NotFound,
  type NotGranted,
  type Schedule,
  type ScheduleChangeInput,
  type ScheduleCreateInput,
  type ScheduleId,
  type ScheduleLimit,
  type ScheduleList,
  type ScheduleShortId,
  type ScheduleTimeInvalid,
  type ScheduleTooOften,
  type ScheduleUnknown,
  SCHEDULES_CAPABILITY,
  Unsupported,
  type WorkspaceId,
} from "@polaris/protocol";
import { Context, Effect, Layer } from "effect";
import type { Actor } from "../transport/actor.ts";

/** A Schedule by its id or by the short id (`s3`) agents and lists use. */
export type ScheduleRef = ScheduleId | ScheduleShortId;

export type ScheduleChange = Omit<ScheduleChangeInput, "scheduleId">;

/** Not found, or not the caller's to see: an agent only reaches its Starter chain's. */
type Refused = ScheduleUnknown | NotGranted | Unsupported;

/**
 * `by` is who asks, from the connection or the calling tool; it becomes a new Schedule's
 * creator and decides which Schedules the caller may see and change. `commandId` is the
 * caller's stable id for a change: a repeat replays its durable receipt, so nothing happens twice.
 */
export class Schedules extends Context.Service<
  Schedules,
  {
    readonly create: (
      input: ScheduleCreateInput,
      by: Actor,
      commandId: CommandId
    ) => Effect.Effect<
      Schedule,
      ScheduleTimeInvalid | ScheduleTooOften | ScheduleLimit | NotFound | NotGranted | Unsupported
    >;
    readonly change: (
      schedule: ScheduleRef,
      change: ScheduleChange,
      by: Actor,
      commandId: CommandId
    ) => Effect.Effect<Schedule, Refused | ScheduleTimeInvalid | ScheduleTooOften | NotFound>;
    readonly pause: (
      schedule: ScheduleRef,
      by: Actor,
      commandId: CommandId
    ) => Effect.Effect<Schedule, Refused>;
    readonly resume: (
      schedule: ScheduleRef,
      by: Actor,
      commandId: CommandId
    ) => Effect.Effect<Schedule, Refused | ScheduleLimit | ScheduleTimeInvalid>;
    readonly cancel: (
      schedule: ScheduleRef,
      by: Actor,
      commandId: CommandId
    ) => Effect.Effect<void, Refused>;
    /** Fires now; how it went is the returned Schedule's `lastFiring`. A repeat never fires again. */
    readonly runNow: (
      schedule: ScheduleRef,
      by: Actor,
      commandId: CommandId
    ) => Effect.Effect<Schedule, Refused>;
    readonly list: (
      filter: { readonly workspaceId?: WorkspaceId | undefined },
      by: Actor
    ) => Effect.Effect<ScheduleList, NotGranted | Unsupported>;
  }
>()("polaris/daemon/schedules/Schedules") {
  /** The Daemon's layer until D1's scheduler replaces it: every call is `Unsupported`. */
  static readonly layerUnavailable = Layer.sync(Schedules, () => {
    const unavailable = Effect.fail(new Unsupported({ capability: SCHEDULES_CAPABILITY }));

    return Schedules.of({
      create: () => unavailable,
      change: () => unavailable,
      pause: () => unavailable,
      resume: () => unavailable,
      cancel: () => unavailable,
      runNow: () => unavailable,
      list: () => unavailable,
    });
  });
}

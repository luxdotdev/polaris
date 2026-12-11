/**
 * Desktop Schedules calls (ENG-1512): only on a Host whose Daemon has `schedules`. This app's
 * connection is the user's, so a Schedule made here is the user's own (`Starter.User`).
 */
import { type LiveSession, watchSchedules } from "@polaris/client";
import { SCHEDULE_ERROR_CODES, SCHEDULES_CAPABILITY, Unsupported } from "@polaris/protocol";
import { Effect, Schema, Stream } from "effect";
import type { IpcError } from "../../shared/api.ts";
import type { RequestInput } from "../../shared/contract.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";

type Tagged = { readonly _tag: string; readonly message: string };

const isScheduleRefusal = (tag: string): tag is keyof typeof SCHEDULE_ERROR_CODES =>
  Object.hasOwn(SCHEDULE_ERROR_CODES, tag);

/** A Schedule refusal keeps its tag and says its E- code; an older Daemon names the upgrade. */
export const toSchedulesIpcError = (error: Tagged): IpcError => {
  if (Schema.is(Unsupported)(error))
    return { code: "Unsupported", message: "Schedules need a newer daemon on this host" };

  if (isScheduleRefusal(error._tag))
    return { code: error._tag, message: error.message, fix: SCHEDULE_ERROR_CODES[error._tag] };

  return toIpcError(error);
};

const live = (hostKey: string) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((connection) => connection.session),
    Effect.flatMap((session): Effect.Effect<LiveSession, Unsupported> =>
      session.capabilities.includes(SCHEDULES_CAPABILITY)
        ? Effect.succeed(session)
        : Effect.fail(new Unsupported({ capability: SCHEDULES_CAPABILITY }))
    )
  );

const onHost = <A, E extends Tagged>(
  hostKey: string,
  call: (session: LiveSession) => Effect.Effect<A, E>
) => live(hostKey).pipe(Effect.flatMap(call), Effect.mapError(toSchedulesIpcError));

export const schedulesHandlers = {
  "schedules.create": ({ hostKey, ...input }: RequestInput<"schedules.create">) =>
    onHost(hostKey, (session) => session.client["schedules.create"](input)),
  "schedules.change": ({ hostKey, ...input }: RequestInput<"schedules.change">) =>
    onHost(hostKey, (session) => session.client["schedules.change"](input)),
  "schedules.pause": ({ hostKey, ...input }: RequestInput<"schedules.pause">) =>
    onHost(hostKey, (session) => session.client["schedules.pause"](input)),
  "schedules.resume": ({ hostKey, ...input }: RequestInput<"schedules.resume">) =>
    onHost(hostKey, (session) => session.client["schedules.resume"](input)),
  "schedules.cancel": ({ hostKey, ...input }: RequestInput<"schedules.cancel">) =>
    onHost(hostKey, (session) => Effect.as(session.client["schedules.cancel"](input), null)),
  "schedules.runNow": ({ hostKey, ...input }: RequestInput<"schedules.runNow">) =>
    onHost(hostKey, (session) => session.client["schedules.runNow"](input)),
  "schedules.readTime": ({ hostKey, ...input }: RequestInput<"schedules.readTime">) =>
    onHost(hostKey, (session) => session.client["schedules.readTime"](input)),
};

/** Ends with its connection, and at once on a Daemon without Schedules; the renderer reopens it. */
export const schedulesOpeners = {
  "schedules.watch": ({ hostKey }: { readonly hostKey: string }) =>
    Stream.unwrap(
      HostDirectory.use((dir) =>
        Effect.map(dir.connection(hostKey), (connection) => watchSchedules(connection))
      )
    ).pipe(Stream.mapError(toSchedulesIpcError)),
};

/**
 * Desktop Schedules calls (ENG-1512): only on a Host whose Daemon has `schedules`. This app's
 * connection is the user's, so a Schedule made here is the user's own (`Starter.User`).
 */
import type { LiveSession } from "@polaris/client";
import {
  SCHEDULE_AGENT_LIMIT_KEY,
  SCHEDULE_ERROR_CODES,
  SCHEDULE_TIME_READER_KEY,
  ScheduleAgentLimit,
  SCHEDULES_CAPABILITY,
  ScheduleTimeReaderSetting,
  Unsupported,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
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

const hostSetting = <S extends Schema.Top>(session: LiveSession, key: string, schema: S) =>
  session.client["settings.get"]({ key, scope: "host" }).pipe(
    Effect.flatMap((setting) =>
      Schema.decodeUnknownEffect(Schema.toCodecJson(schema))(setting.value)
    )
  );

const setHostSetting = <S extends Schema.Top>(
  session: LiveSession,
  key: string,
  schema: S,
  value: S["Type"]
) =>
  Schema.encodeEffect(Schema.toCodecJson(schema))(value).pipe(
    Effect.flatMap((json) => session.client["settings.set"]({ key, scope: "host", value: json })),
    Effect.as(null)
  );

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
  "schedules.list": ({ hostKey, ...input }: RequestInput<"schedules.list">) =>
    onHost(hostKey, (session) => session.client["schedules.list"](input)),
  "schedules.hostSettings": ({ hostKey }: RequestInput<"schedules.hostSettings">) =>
    onHost(hostKey, (session) =>
      Effect.all({
        agentLimit: hostSetting(session, SCHEDULE_AGENT_LIMIT_KEY, ScheduleAgentLimit),
        timeReader: hostSetting(session, SCHEDULE_TIME_READER_KEY, ScheduleTimeReaderSetting),
      })
    ),
  "schedules.setAgentLimit": ({ hostKey, limit }: RequestInput<"schedules.setAgentLimit">) =>
    onHost(hostKey, (session) =>
      setHostSetting(session, SCHEDULE_AGENT_LIMIT_KEY, ScheduleAgentLimit, limit)
    ),
  "schedules.setTimeReader": ({ hostKey, choice }: RequestInput<"schedules.setTimeReader">) =>
    onHost(hostKey, (session) =>
      setHostSetting(session, SCHEDULE_TIME_READER_KEY, ScheduleTimeReaderSetting, choice)
    ),
};

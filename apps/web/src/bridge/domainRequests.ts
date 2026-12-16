/**
 * Domain Daemon-forwarded request handlers for the Web App Relay bridge: Data, Traces, Requests,
 * Vulnerabilities, Exposure, Shared Memory, Host Telemetry, Voice, Aside and Secret Requests.
 */
import {
  AsideRefused,
  type Capability,
  DATA_CAPABILITY,
  DATA_WRITE_CAPABILITY,
  EXPOSURE_CAPABILITY,
  PRODUCT_TELEMETRY_SETTING_KEY,
  REQUESTS_CAPABILITY,
  SCHEDULE_AGENT_LIMIT_KEY,
  SCHEDULE_TIME_READER_KEY,
  ScheduleAgentLimit,
  SCHEDULES_CAPABILITY,
  ScheduleTimeReaderSetting,
  SCHEMA_DIFF_CAPABILITY,
  SCHEMA_DIFF_TURNS_CAPABILITY,
  SecretValue,
  SHARED_MEMORY_CAPABILITY,
  SHARED_MEMORY_ENABLED_KEY,
  TRACES_CAPABILITY,
  TRACES_COMPARE_CAPABILITY,
  TRACES_PROFILES_CAPABILITY,
  TRACES_SETTINGS_CAPABILITY,
  TRACES_SKILL_CAPABILITY,
  Unsupported,
  VULNERABILITIES_CAPABILITY,
  VULNERABILITY_BOOKS_CAPABILITY,
} from "@polaris/protocol";
import { Effect, Option, Redacted, Schema } from "effect";
import {
  HostChangedError,
  InvalidSettingError,
  type TaggedFailure,
  toDataIpcError,
  toExposureIpcError,
  toMemoryIpcError,
  toRequestsIpcError,
  toSchedulesIpcError,
  toTracesIpcError,
  toVulnerabilitiesIpcError,
} from "./errors.ts";
import type { LiveRelayHost } from "./hostConnection.ts";
import { fail, type HostLookup, type PartialHandlers, runOnHost } from "./coreRequests.ts";

const DATA_SQLITE_CAPABILITY = "data.sqlite" as const;

const checkSecret = Schema.decodeUnknownOption(SecretValue);

const withCap = <A, E extends TaggedFailure>(
  live: LiveRelayHost,
  capability: Capability,
  run: () => Effect.Effect<A, E>
): Effect.Effect<A, E | Unsupported> =>
  live.capabilities.includes(capability) ? run() : Effect.fail(new Unsupported({ capability }));

const memoryHost = <A, E extends TaggedFailure>(
  lookup: HostLookup,
  {
    hostKey,
    hostId,
    epoch,
  }: { readonly hostKey: string; readonly hostId: string; readonly epoch: number },
  run: (live: LiveRelayHost) => Effect.Effect<A, E>
) =>
  runOnHost(
    lookup,
    hostKey,
    (live): Effect.Effect<A, E | Unsupported | HostChangedError> => {
      if (live.epoch !== epoch || live.host.hostId !== hostId)
        return Effect.fail(new HostChangedError({ message: "The host connection changed." }));

      return withCap(live, SHARED_MEMORY_CAPABILITY, () => run(live));
    },
    toMemoryIpcError
  );

const decodeBoolSetting = (entry: { readonly value: unknown }) =>
  Schema.decodeUnknownEffect(Schema.Boolean)(entry.value).pipe(
    Effect.mapError(
      () => new InvalidSettingError({ message: "Couldn’t read whether shared memory is on." })
    )
  );

const vulnerabilityCapabilityFor = (input: { readonly book?: unknown }) =>
  input.book === undefined ? VULNERABILITIES_CAPABILITY : VULNERABILITY_BOOKS_CAPABILITY;

const hostSetting = <S extends Schema.Top>(live: LiveRelayHost, key: string, schema: S) =>
  live.client["settings.get"]({ key, scope: "host" }).pipe(
    Effect.flatMap((setting) =>
      Schema.decodeUnknownEffect(Schema.toCodecJson(schema))(setting.value)
    )
  );

const setHostSetting = <S extends Schema.Top>(
  live: LiveRelayHost,
  key: string,
  schema: S,
  value: S["Type"]
) =>
  Schema.encodeEffect(Schema.toCodecJson(schema))(value).pipe(
    Effect.flatMap((json) => live.client["settings.set"]({ key, scope: "host", value: json })),
    Effect.as(null)
  );

export const domainDaemonHandlers = (lookup: HostLookup): PartialHandlers => {
  const on = <A, E extends TaggedFailure>(
    hostKey: string,
    use: (live: LiveRelayHost) => Effect.Effect<A, E>
  ) => runOnHost(lookup, hostKey, use);

  const onData = <A, E extends TaggedFailure>(
    hostKey: string,
    capability: Capability,
    use: (live: LiveRelayHost) => Effect.Effect<A, E>
  ) => runOnHost(lookup, hostKey, (s) => withCap(s, capability, () => use(s)), toDataIpcError);

  const onTraces = <A, E extends TaggedFailure>(
    hostKey: string,
    capability: Capability,
    use: (live: LiveRelayHost) => Effect.Effect<A, E>
  ) => runOnHost(lookup, hostKey, (s) => withCap(s, capability, () => use(s)), toTracesIpcError);

  const onRequests = <A, E extends TaggedFailure>(
    hostKey: string,
    use: (live: LiveRelayHost) => Effect.Effect<A, E>
  ) =>
    runOnHost(
      lookup,
      hostKey,
      (s) => withCap(s, REQUESTS_CAPABILITY, () => use(s)),
      toRequestsIpcError
    );

  const onSchedules = <A, E extends TaggedFailure>(
    hostKey: string,
    run: (live: LiveRelayHost) => Effect.Effect<A, E>
  ) =>
    runOnHost(
      lookup,
      hostKey,
      (s) => withCap(s, SCHEDULES_CAPABILITY, () => run(s)),
      toSchedulesIpcError
    );

  return {
    "telemetry.status": ({ hostKey }) => on(hostKey, (s) => s.client["telemetry.status"]({})),
    "telemetry.lastReport": ({ hostKey }) =>
      on(hostKey, (s) => s.client["telemetry.lastReport"]({})),
    "telemetry.installationIds": ({ hostKey }) =>
      on(hostKey, (s) => s.client["telemetry.installationIds"]({})),
    "telemetry.resetInstallationIds": ({ hostKey }) =>
      on(hostKey, (s) => s.client["telemetry.resetInstallationIds"]({})),
    "telemetry.hostSetting": ({ hostKey }) =>
      on(hostKey, (s) =>
        Effect.map(
          s.client["settings.get"]({ key: PRODUCT_TELEMETRY_SETTING_KEY, scope: "host" }),
          (entry) => entry.value
        )
      ),
    "telemetry.setHostSetting": ({ hostKey, value }) =>
      on(hostKey, (s) =>
        Effect.as(
          s.client["settings.set"]({ key: PRODUCT_TELEMETRY_SETTING_KEY, scope: "host", value }),
          null
        )
      ),
    "memory.enabled": (host) =>
      memoryHost(lookup, host, (s) =>
        Effect.flatMap(
          s.client["settings.get"]({ key: SHARED_MEMORY_ENABLED_KEY }),
          decodeBoolSetting
        )
      ),
    "memory.setEnabled": ({ hostKey, hostId, epoch, enabled }) =>
      memoryHost(lookup, { hostKey, hostId, epoch }, (s) =>
        Effect.flatMap(
          s.client["settings.set"]({ key: SHARED_MEMORY_ENABLED_KEY, value: enabled }),
          decodeBoolSetting
        )
      ),
    "memory.search": ({ hostKey, hostId, epoch, ...input }) =>
      memoryHost(lookup, { hostKey, hostId, epoch }, (s) => s.client["memory.search"](input)),
    "memory.read": ({ hostKey, hostId, epoch, ...input }) =>
      memoryHost(lookup, { hostKey, hostId, epoch }, (s) => s.client["memory.read"](input)),
    "memory.preview": ({ hostKey, hostId, epoch, ...input }) =>
      memoryHost(lookup, { hostKey, hostId, epoch }, (s) => s.client["memory.preview"](input)),
    "memory.revise": ({ hostKey, hostId, epoch, ...input }) =>
      memoryHost(lookup, { hostKey, hostId, epoch }, (s) => s.client["memory.revise"](input)),
    "memory.forget": ({ hostKey, hostId, epoch, ...input }) =>
      memoryHost(lookup, { hostKey, hostId, epoch }, (s) => s.client["memory.forget"](input)),
    "voice.settings": ({ hostKey }) =>
      on(hostKey, (s) =>
        Effect.map(s.client["voice.settings"](), ({ provider, keySet, store }) => ({
          provider,
          keySet,
          store,
        }))
      ),
    "voice.setKey": ({ hostKey, provider, key }) =>
      on(hostKey, (s) =>
        Effect.map(
          s.client["voice.setKey"]({ provider, key: key === null ? null : Redacted.make(key) }),
          ({ provider: p, keySet, store }) => ({ provider: p, keySet, store })
        )
      ),
    "aside.ask": ({ hostKey, sessionId, question }) =>
      on(hostKey, (s) =>
        s.client["aside.ask"]({ sessionId, question }).pipe(
          Effect.catchTag("AsideRefused", ({ reason }) =>
            Effect.fail(new AsideRefused({ reason, message: "" }))
          )
        )
      ),
    "aside.stop": ({ hostKey, sessionId, entryId }) =>
      on(hostKey, (s) => Effect.as(s.client["aside.stop"]({ sessionId, entryId }), null)),
    "aside.clear": ({ hostKey, sessionId }) =>
      on(hostKey, (s) => Effect.as(s.client["aside.clear"]({ sessionId }), null)),
    "secret.provide": async ({ hostKey, sessionId, requestId, value }) => {
      const checked = checkSecret(value.trim());

      if (Option.isNone(checked))
        return fail({ code: "InvalidInput", message: "Invalid secret value" });

      return on(hostKey, (s) =>
        Effect.as(
          s.client["secret.provide"]({ sessionId, requestId, value: Redacted.make(checked.value) }),
          null
        )
      );
    },
    "data.schemaDiff": ({ hostKey, ...input }) =>
      onData(hostKey, SCHEMA_DIFF_CAPABILITY, (s) => {
        const { turns: _turns, ...single } = input;

        return s.client["data.schemaDiff"](
          s.capabilities.includes(SCHEMA_DIFF_TURNS_CAPABILITY) ? input : single
        );
      }),
    "data.describe": ({ hostKey, ...input }) =>
      onData(hostKey, DATA_CAPABILITY, (s) => s.client["data.describe"](input)),
    "data.edits.commit": ({ hostKey, ...input }) =>
      onData(hostKey, DATA_WRITE_CAPABILITY, (s) => s.client["data.edits.commit"](input)),
    "data.query": ({ hostKey, ...input }) =>
      onData(hostKey, DATA_CAPABILITY, (s) => s.client["data.query"](input)),
    "data.source.save": ({ hostKey, password, ...input }) =>
      onData(hostKey, DATA_CAPABILITY, (s) =>
        s.client["data.source.save"](
          password === undefined ? input : { ...input, password: Redacted.make(password) }
        )
      ),
    "data.source.saveFile": ({ hostKey, ...input }) =>
      onData(hostKey, DATA_SQLITE_CAPABILITY, (s) => s.client["data.source.saveFile"](input)),
    "data.source.remove": ({ hostKey, ...input }) =>
      onData(hostKey, DATA_CAPABILITY, (s) =>
        Effect.as(s.client["data.source.remove"](input), null)
      ),
    "data.source.label": ({ hostKey, ...input }) =>
      onData(hostKey, DATA_CAPABILITY, (s) => s.client["data.source.label"](input)),
    "data.queryLog.page": ({ hostKey, ...input }) =>
      onData(hostKey, DATA_CAPABILITY, (s) => s.client["data.queryLog.page"](input)),
    "data.source.access": ({ hostKey, ...input }) =>
      onData(hostKey, DATA_CAPABILITY, (s) => s.client["data.source.access"](input)),
    "traces.get": ({ hostKey, ...input }) =>
      onTraces(hostKey, TRACES_CAPABILITY, (s) => s.client["traces.get"](input)),
    "traces.span": ({ hostKey, ...input }) =>
      onTraces(hostKey, TRACES_CAPABILITY, (s) => s.client["traces.span"](input)),
    "traces.settings": ({ hostKey, ...input }) =>
      onTraces(hostKey, TRACES_SETTINGS_CAPABILITY, (s) => s.client["traces.settings"](input)),
    "traces.setSettings": ({ hostKey, ...input }) =>
      onTraces(hostKey, TRACES_SETTINGS_CAPABILITY, (s) => s.client["traces.setSettings"](input)),
    "traces.installSkill": ({ hostKey, ...input }) =>
      onTraces(hostKey, TRACES_SKILL_CAPABILITY, (s) => s.client["traces.installSkill"](input)),
    "traces.compare": ({ hostKey, ...input }) =>
      onTraces(hostKey, TRACES_COMPARE_CAPABILITY, (s) => s.client["traces.compare"](input)),
    "profiles.attach": ({ hostKey, ...input }) =>
      onTraces(hostKey, "traces.profiles.attach", (s) => s.client["profiles.attach"](input)),
    "profiles.get": ({ hostKey, ...input }) =>
      onTraces(hostKey, TRACES_PROFILES_CAPABILITY, (s) => s.client["profiles.get"](input)),
    "profiles.restartWithProfiling": ({ hostKey, ...input }) =>
      onTraces(hostKey, TRACES_PROFILES_CAPABILITY, (s) =>
        s.client["profiles.restartWithProfiling"](input)
      ),
    "requests.save": ({ hostKey, ...input }) =>
      onRequests(hostKey, (s) => s.client["requests.save"](input)),
    "requests.send": ({ hostKey, ...input }) =>
      onRequests(hostKey, (s) => s.client["requests.send"](input)),
    "requests.variables": ({ hostKey, ...input }) =>
      onRequests(hostKey, (s) => s.client["requests.variables"](input)),
    "requests.sendLog.page": ({ hostKey, ...input }) =>
      onRequests(hostKey, (s) => s.client["requests.sendLog.page"](input)),
    "requests.send.get": ({ hostKey, ...input }) =>
      onRequests(hostKey, (s) => s.client["requests.send.get"](input)),
    "requests.curl.parse": ({ hostKey, ...input }) =>
      onRequests(hostKey, (s) => s.client["requests.curl.parse"](input)),
    "requests.curl.format": ({ hostKey, ...input }) =>
      onRequests(hostKey, (s) => s.client["requests.curl.format"](input)),
    "vulnerabilities.dismiss": ({ hostKey, ...input }) =>
      runOnHost(
        lookup,
        hostKey,
        (s) =>
          withCap(s, vulnerabilityCapabilityFor(input), () =>
            s.client["vulnerabilities.dismiss"](input)
          ),
        toVulnerabilitiesIpcError
      ),
    "vulnerabilities.reopen": ({ hostKey, ...input }) =>
      runOnHost(
        lookup,
        hostKey,
        (s) =>
          withCap(s, vulnerabilityCapabilityFor(input), () =>
            s.client["vulnerabilities.reopen"](input)
          ),
        toVulnerabilitiesIpcError
      ),
    "vulnerabilities.books": ({ hostKey, ...input }) =>
      runOnHost(
        lookup,
        hostKey,
        (s) =>
          withCap(s, VULNERABILITY_BOOKS_CAPABILITY, () =>
            s.client["vulnerabilities.books"](input)
          ),
        toVulnerabilitiesIpcError
      ),
    "schedules.create": ({ hostKey, ...input }) =>
      onSchedules(hostKey, (s) => s.client["schedules.create"](input)),
    "schedules.change": ({ hostKey, ...input }) =>
      onSchedules(hostKey, (s) => s.client["schedules.change"](input)),
    "schedules.pause": ({ hostKey, ...input }) =>
      onSchedules(hostKey, (s) => s.client["schedules.pause"](input)),
    "schedules.resume": ({ hostKey, ...input }) =>
      onSchedules(hostKey, (s) => s.client["schedules.resume"](input)),
    "schedules.cancel": ({ hostKey, ...input }) =>
      onSchedules(hostKey, (s) => Effect.as(s.client["schedules.cancel"](input), null)),
    "schedules.runNow": ({ hostKey, ...input }) =>
      onSchedules(hostKey, (s) => s.client["schedules.runNow"](input)),
    "schedules.readTime": ({ hostKey, ...input }) =>
      onSchedules(hostKey, (s) => s.client["schedules.readTime"](input)),
    "schedules.list": ({ hostKey, ...input }) =>
      onSchedules(hostKey, (s) => s.client["schedules.list"](input)),
    "schedules.hostSettings": ({ hostKey }) =>
      onSchedules(hostKey, (s) =>
        Effect.all({
          agentLimit: hostSetting(s, SCHEDULE_AGENT_LIMIT_KEY, ScheduleAgentLimit),
          timeReader: hostSetting(s, SCHEDULE_TIME_READER_KEY, ScheduleTimeReaderSetting),
        })
      ),
    "schedules.setAgentLimit": ({ hostKey, limit }) =>
      onSchedules(hostKey, (s) =>
        setHostSetting(s, SCHEDULE_AGENT_LIMIT_KEY, ScheduleAgentLimit, limit)
      ),
    "schedules.setTimeReader": ({ hostKey, choice }) =>
      onSchedules(hostKey, (s) =>
        setHostSetting(s, SCHEDULE_TIME_READER_KEY, ScheduleTimeReaderSetting, choice)
      ),
    "exposure.probe": ({ hostKey, ...input }) =>
      runOnHost(
        lookup,
        hostKey,
        (s) => withCap(s, EXPOSURE_CAPABILITY, () => s.client["exposure.probe"](input)),
        toExposureIpcError
      ),
  };
};

import { attachMemoryFromContext } from "./tools/memory.ts";
import { settingsAccessAt } from "../settings/rpc.ts";
import { hostSettingsPath } from "../settings/index.ts";
import { hostSessionDefaultsAt } from "./sessions/defaults.ts";
import { Engine } from "../engine/Engine.ts";
import { refuseUnobservedLeadDismiss } from "../engine/leadDismissCall.ts";
import { sessionControl, type SessionDefaultsFor } from "./sessions/control.ts";
import { messageUserHook } from "./sessions/messageUser.ts";
import { Profiles } from "../traces/profiles/service.ts";
import { sessionProfileTools } from "./sessions/profiles.ts";
import { Duration, Effect, Option, Predicate, Schedule, Schema } from "effect";
import type { SessionId } from "@polaris/protocol";
import type { McpBinding } from "./binding.ts";
import { closedResult, missingToolFinding, type Revocation, revokedFinding } from "./revocation.ts";
import { EventStore } from "../store/EventStore.ts";
import { type Notifier, notifier, type SessionTools, sessionTools } from "./sessions/index.ts";
import {
  type CatalogOptions,
  type ConstellationCommands,
  type LeadStarted,
  attachNavigatorHooks,
  attachSessionTools,
  attachVisualizations,
  availableConstellationTools,
  navigatorQuestionHooks,
  withheldToolResult,
} from "./tools.ts";
import { errorResult, McpCallMeta } from "./tools/shared.ts";
import { isForegroundStart } from "./tools/subagent.ts";
import { subagentDepth, subagentSessions } from "../subagents/spawn/index.ts";
import { subagentRouting } from "../subagents/spawn/routing.ts";
import { DataSources, DataQueries } from "../data/services.ts";
import { TraceStore } from "../traces/storeService.ts";
import { TraceRuntime } from "../traces/runtimeService.ts";
import { TraceSessions } from "../traces/sessionsService.ts";
import { sessionTraceTools } from "./sessions/traces.ts";
import { sessionDataTools } from "./sessions/data.ts";
import { sessionRequestTools } from "./sessions/requests.ts";
import { sessionOriginTools } from "./sessions/origins.ts";
import { Origins } from "../origins/service.ts";
import { Exposure } from "../exposure/service.ts";
import { sessionExposureTools } from "../exposure/agent.ts";
import { sessionVulnerabilityTools } from "./sessions/vulnerabilities.ts";
import { Vulnerabilities } from "../vulnerabilities/service.ts";
import { RequestSends } from "../requests/sendsService.ts";
import { OriginApprovals, registerOriginGate } from "../requests/approvals/index.ts";
import { type EndpointPort, McpTokens, leadStarted } from "./tokens.ts";
import { loopbackRequest } from "../transport/loopbackHttp.ts";
import type { HeldRefusal } from "../constellation/sweeps/index.ts";
import { heldFromPairs } from "./sessions/pairs.ts";
import { Schedules } from "../schedules/service.ts";
import { ScheduleHostTime, sessionScheduleTools } from "./tools/schedules.ts";
import { attachInspectionTools, type InspectionTools } from "./inspection/catalog.ts";
import { DesktopInspection } from "./inspection/relay.ts";
import { recentDaemonLogs } from "./inspection/logs.ts";
import { paths } from "../paths.ts";
import { DeveloperModeState } from "../developerMode/service.ts";
import { attachUsageSnapshot } from "./tools/usageSnapshot.ts";

const Message = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optionalKey(Schema.Unknown),
});

const Initialize = Schema.Struct({ protocolVersion: Schema.String });

const Call = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optionalKey(Schema.Json),
  _meta: Schema.optionalKey(McpCallMeta),
});

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

const decodeMessage = Schema.decodeUnknownOption(Message);

const decodeInitialize = Schema.decodeUnknownOption(Initialize);

const decodeCall = Schema.decodeUnknownOption(Call);

const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];

const protocolVersion = "2025-11-25";

const rpcError = (id: string | number | null, code: number, message: string) =>
  Response.json({ jsonrpc: "2.0", id, error: { code, message } });

/** A live binding, or the reason a known token's binding closed (ENG-1149). */
type Caller = McpBinding | Revocation;

const catalogFor = (
  caller: Caller,
  commands: ConstellationCommands,
  started: LeadStarted,
  options: CatalogOptions
) =>
  Predicate.isString(caller)
    ? Promise.resolve([])
    : availableConstellationTools(caller, commands, started, options);

const refuseTool = (caller: Caller, name: string, available: ReadonlyArray<string>) => {
  if (Predicate.isString(caller)) return closedResult(revokedFinding(caller));

  if ("polarisSubagent" in caller && name === "subagent") return errorResult(subagentDepth());

  return closedResult(missingToolFinding(name, available));
};

const allowForegroundWait = (
  name: string,
  args: typeof Schema.Json.Type,
  releaseIdleTimeout: () => void
) => {
  if (name === "subagent" && isForegroundStart(args)) releaseIdleTimeout();
};

const responseFor = async (
  caller: Caller,
  message: typeof Message.Type,
  commands: ConstellationCommands,
  started: LeadStarted,
  options: CatalogOptions,
  signal: AbortSignal,
  releaseIdleTimeout: () => void
): Promise<Response> => {
  const id = message.id;

  if (id === undefined) {
    return message.method.startsWith("notifications/")
      ? new Response(null, { status: 202 })
      : rpcError(null, -32600, "A request needs an id");
  }

  const result = <A>(value: A) => Response.json({ jsonrpc: "2.0", id, result: value });

  switch (message.method) {
    case "initialize": {
      const params = decodeInitialize(message.params);

      if (Option.isNone(params)) return rpcError(id, -32602, "Invalid initialize parameters");

      return result({
        protocolVersion: versions.includes(params.value.protocolVersion)
          ? params.value.protocolVersion
          : protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "polaris", version: "1" },
      });
    }

    case "ping":
      return result({});
    case "tools/list":
      return result({
        tools: (await catalogFor(caller, commands, started, options)).map(
          ({ name, description, inputSchema, annotations }) => ({
            name,
            description,
            inputSchema,
            annotations,
          })
        ),
      });
    case "tools/call": {
      const params = decodeCall(message.params);

      if (Option.isNone(params)) return rpcError(id, -32602, "Invalid tool call parameters");

      const tools = await catalogFor(caller, commands, started, options);
      const tool = tools.find((item) => item.name === params.value.name);

      if (tool === undefined)
        return result(
          (Predicate.isString(caller)
            ? null
            : await withheldToolResult(commands, caller.sessionId, params.value.name)) ??
            refuseTool(
              caller,
              params.value.name,
              tools.map((item) => item.name)
            )
        );

      const args = params.value.arguments ?? {};

      allowForegroundWait(tool.name, args, releaseIdleTimeout);

      return result(await tool.call(args, signal, params.value._meta));
    }

    default:
      return rpcError(id, -32601, "Method not found");
  }
};

/** A request that fails inside the Daemon still answers JSON-RPC: a non-2xx reply ends a strict client's transport (ENG-1150). */
const answer = (respond: () => Promise<Response>, id: string | number | undefined) =>
  respond().catch(() =>
    rpcError(id ?? null, -32603, "Polaris couldn't finish this request. Call again.")
  );

/** The agent trace tools, when Traces runs here; Self-Traces read while Developer Mode is on. */
const traceToolsFromContext = (
  sources: Parameters<typeof sessionTraceTools>[3],
  held: (sessionId: SessionId, what: string) => Effect.Effect<HeldRefusal | null>
) =>
  Effect.gen(function* () {
    const store = yield* Effect.serviceOption(TraceStore);
    const runtime = yield* Effect.serviceOption(TraceRuntime);
    const sessions = yield* Effect.serviceOption(TraceSessions);
    const developerMode = yield* Effect.serviceOption(DeveloperModeState);

    if (Option.isNone(store) || Option.isNone(runtime) || Option.isNone(sessions)) return undefined;

    return sessionTraceTools(
      store.value,
      runtime.value,
      sessions.value,
      sources,
      Option.isSome(developerMode) ? developerMode.value.current : undefined,
      undefined,
      (sessionId) => held(sessionId, "Polaris's own traces")
    );
  });

/** The agent profile tools, when Profiles runs here; `self` uses the Self-Traces gate. */
const profileToolsFromContext = (
  held: (sessionId: SessionId, what: string) => Effect.Effect<HeldRefusal | null>
) =>
  Effect.gen(function* () {
    const profiles = yield* Effect.serviceOption(Profiles);
    const traceSessions = yield* Effect.serviceOption(TraceSessions);
    const traceStore = yield* Effect.serviceOption(TraceStore);
    const developerMode = yield* Effect.serviceOption(DeveloperModeState);

    if (Option.isNone(profiles) || Option.isNone(traceSessions) || Option.isNone(traceStore))
      return undefined;

    return sessionProfileTools(
      profiles.value,
      traceSessions.value,
      traceStore.value,
      Option.isSome(developerMode) ? developerMode.value.current : undefined,
      (sessionId) => held(sessionId, "Polaris's own traces")
    );
  });

/** `send_request`, when Requests runs here; the gate registers once per Host, as agents send only here. */
const requestToolsFromContext = (store: EventStore["Service"]) =>
  Effect.gen(function* () {
    const sends = yield* Effect.serviceOption(RequestSends);
    const approvals = yield* Effect.serviceOption(OriginApprovals);

    if (Option.isNone(sends) || Option.isNone(approvals)) return undefined;

    yield* registerOriginGate.pipe(
      Effect.provideService(RequestSends, sends.value),
      Effect.provideService(OriginApprovals, approvals.value)
    );

    return sessionRequestTools(store, sends.value, approvals.value);
  });

/** `origins`, when the Daemon runs `Origins` (ADR 0111). */
const originToolsFromContext = (store: EventStore["Service"]) =>
  Effect.map(Effect.serviceOption(Origins), (origins) =>
    Option.match(origins, {
      onNone: () => ({}),
      onSome: (service) => ({ origins: sessionOriginTools(store, service) }),
    })
  );

/** `exposure`, when the Daemon runs Exposure and Origin Approvals (ENG-1091). */
const exposureToolsFromContext = (store: EventStore["Service"]) =>
  Effect.gen(function* () {
    const exposure = yield* Effect.serviceOption(Exposure);
    const approvals = yield* Effect.serviceOption(OriginApprovals);

    return Option.isSome(exposure) && Option.isSome(approvals)
      ? { exposure: sessionExposureTools(store, exposure.value, approvals.value) }
      : {};
  });

/** `schedules` and `schedule`, when the Daemon runs `Schedules` (ADR 0145). */
const scheduleToolsFromContext = (store: EventStore["Service"]) =>
  Effect.gen(function* () {
    const schedules = yield* Effect.serviceOption(Schedules);
    const time = yield* ScheduleHostTime;

    return Option.isSome(schedules)
      ? { schedules: sessionScheduleTools(store, schedules.value, time) }
      : {};
  });

/** The Vulnerability tools, when the Daemon runs `Vulnerabilities` (ADR 0123). */
const vulnerabilityToolsFromContext = Effect.gen(function* () {
  const vulnerabilities = yield* Effect.serviceOption(Vulnerabilities);
  const engine = yield* Effect.serviceOption(Engine);

  return Option.match(vulnerabilities, {
    onNone: () => ({}),
    onSome: (service) => ({
      vulnerabilities: sessionVulnerabilityTools(
        service,
        Option.match(engine, {
          onNone: () => refuseUnobservedLeadDismiss,
          onSome: (running) => running.verifyLeadDismissCall,
        })
      ),
    }),
  });
});

const attachControl = (
  sessions: SessionTools,
  store: EventStore["Service"],
  defaults?: SessionDefaultsFor
) =>
  Effect.gen(function* () {
    const engine = yield* Effect.serviceOption(Engine);

    if (Option.isNone(engine)) return;
    const selected = defaults ?? hostSessionDefaultsAt();
    const route = yield* subagentRouting(selected);

    Object.assign(sessions, {
      control: sessionControl(store, engine.value, selected),
      subagent: yield* subagentSessions(store, engine.value.dispatch, route),
    });
  });

/** The Navigator's `message_user` asks through the Engine (ADR 0124). */
const attachMessageUser = (commands: ConstellationCommands) =>
  Effect.gen(function* () {
    const engine = yield* Effect.serviceOption(Engine);

    if (Option.isSome(engine))
      attachNavigatorHooks(commands, {
        messageUser: messageUserHook(engine.value.askUser),
      });
  });

const inspectionToolsFromContext = (
  commands: ConstellationCommands,
  held: InspectionTools["held"]
) =>
  Effect.gen(function* () {
    const mode = yield* Effect.serviceOption(DeveloperModeState);
    const inspection = yield* Effect.serviceOption(DesktopInspection);

    if (Option.isSome(mode) && Option.isSome(inspection)) {
      const directory = paths().logs;
      attachInspectionTools(commands, {
        enabled: Effect.map(mode.value.current, (value) => value.effective),
        logs: (lines, stream) => recentDaemonLogs(directory, lines, stream),
        snapshot: inspection.value.snapshot,
        held,
      });
    }
  });

class PortBusy extends Schema.TaggedError<PortBusy>()("PortBusy", { port: Schema.Int }) {}

const RETRY_SPACING = Duration.millis(100);

/** How long a restarting Daemon waits for its predecessor to release the recorded port. */
const STABLE_PATIENCE = Duration.seconds(2);

/** The preferred port once it is free within `patience`, else an ephemeral one. */
const bindPreferred = <S>(
  serve: (port: number) => S,
  preferred: number | null,
  patience: Duration.Duration
) =>
  preferred === null
    ? Effect.sync(() => serve(0))
    : Effect.try({
        try: () => serve(preferred),
        catch: () => new PortBusy({ port: preferred }),
      }).pipe(
        Effect.retry({
          schedule: Schedule.spaced(RETRY_SPACING),
          times: Math.floor(Duration.toMillis(patience) / Duration.toMillis(RETRY_SPACING)),
        }),
        // A Harness still on the old URL can't reach this Daemon now.
        Effect.catchTag("PortBusy", () => Effect.sync(() => serve(0)))
      );

/** Binds the recorded port when it is free, and records the port it bound when that moved. */
const bindStable = Effect.fnUntraced(function* <S extends { readonly port: number | undefined }>(
  serve: (port: number) => S,
  recorded: EndpointPort,
  patience: Duration.Duration
) {
  const preferred = yield* recorded.read.pipe(Effect.orElseSucceed(() => null));
  const server = yield* bindPreferred(serve, preferred, patience);

  if (server.port !== undefined && server.port !== preferred)
    yield* Effect.ignore(recorded.record(server.port));

  return server;
});

const bind = <S extends { readonly port: number | undefined }>(
  port: McpListenPort,
  serve: (port: number) => S,
  recorded: EndpointPort
) =>
  Predicate.isNumber(port)
    ? Effect.sync(() => serve(port))
    : bindStable(
        serve,
        recorded,
        port === "stable" ? STABLE_PATIENCE : Duration.fromInputUnsafe(port.patience)
      );

/**
 * A port to bind, or `stable`: the one this Host's listener last bound, when it frees up within
 * two seconds (ADR 0121). `{ patience }` is `stable` with another wait.
 */
export type McpListenPort = number | "stable" | { readonly patience: Duration.Input };

/** One listener per Host; JSON responses only, with no SSE connection or per-session process. */
export const mcpHttp = (
  commands: ConstellationCommands,
  port: McpListenPort = 0,
  requestSecret?: SessionTools["requestSecret"],
  sessionDefaults?: SessionDefaultsFor
) =>
  Effect.gen(function* () {
    const tokens = yield* McpTokens;
    const store = yield* Effect.serviceOption(EventStore);
    const held = heldFromPairs(Option.getOrUndefined(store));
    yield* inspectionToolsFromContext(commands, held);
    yield* attachMemoryFromContext(commands);
    attachNavigatorHooks(commands, navigatorQuestionHooks);

    const started: LeadStarted = yield* leadStarted;

    const notifications: Notifier | null = Option.isSome(store) ? notifier(store.value) : null;

    // The same commands reach Claude's in-process tools, so they serve the session tools too.
    const sources = yield* Effect.serviceOption(DataSources);
    const queries = yield* Effect.serviceOption(DataQueries);

    if (Option.isSome(store) && notifications !== null) {
      const sessions = sessionTools(store.value, notifications, requestSecret);
      yield* attachControl(sessions, store.value, sessionDefaults);
      yield* attachMessageUser(commands);

      Object.assign(sessions, {
        settings: yield* settingsAccessAt(hostSettingsPath),
      });

      const data =
        Option.isSome(sources) && Option.isSome(queries)
          ? sessionDataTools(store.value, sources.value, queries.value)
          : undefined;

      const traces = yield* traceToolsFromContext(Option.getOrUndefined(sources), held);

      if (traces !== undefined) Object.assign(sessions, { traces });

      const profileTools = yield* profileToolsFromContext(held);

      if (profileTools !== undefined) Object.assign(sessions, { profiles: profileTools });

      const requests = yield* requestToolsFromContext(store.value);

      if (requests !== undefined) Object.assign(sessions, { requests });

      Object.assign(sessions, yield* originToolsFromContext(store.value));
      Object.assign(sessions, yield* exposureToolsFromContext(store.value));
      Object.assign(sessions, yield* vulnerabilityToolsFromContext);
      Object.assign(sessions, yield* scheduleToolsFromContext(store.value));

      attachSessionTools(
        commands,
        Object.assign(sessions, data === undefined ? undefined : { data })
      );
    }

    yield* attachUsageSnapshot(commands);
    attachVisualizations(commands, tokens.visualizations);

    const active = new Map<string, AbortController>();

    const serve = (port: number) =>
      Bun.serve({
        hostname: "127.0.0.1",
        port,
        maxRequestBodySize: 1024 * 1024,
        fetch: async (request, server) => {
          const url = new URL(request.url);

          if (!loopbackRequest(request)) return new Response(null, { status: 403 });
          const token = /^\/mcp\/([a-f0-9]{64})$/.exec(url.pathname)?.[1];

          if (token === undefined) return new Response(null, { status: 401 });
          const binding = await Effect.runPromise(tokens.authenticate(token));

          // A closed binding still answers, with why, so its Harness keeps the transport.
          const caller: Caller | null =
            binding ??
            (await Effect.runPromise(
              tokens.revocation(token).pipe(Effect.orElseSucceed(() => null))
            ));

          if (caller === null) return new Response(null, { status: 401 });

          if (request.method !== "POST")
            return new Response(null, { status: 405, headers: { Allow: "POST" } });

          if (!request.headers.get("content-type")?.startsWith("application/json"))
            return new Response(null, { status: 415 });
          const version = request.headers.get("mcp-protocol-version");

          if (version !== null && !versions.includes(version))
            return new Response(null, { status: 400 });
          const json = decodeJson(await request.text());

          if (Option.isNone(json)) return rpcError(null, -32700, "Invalid JSON");
          const message = decodeMessage(json.value);

          if (Option.isNone(message)) return rpcError(null, -32600, "Invalid JSON-RPC message");

          const key = (id: string | number) => `${token}:${JSON.stringify(id)}`;

          if (message.value.method === "notifications/cancelled") {
            const cancelled = Schema.decodeUnknownOption(
              Schema.Struct({ requestId: Schema.Union([Schema.String, Schema.Number]) })
            )(message.value.params);

            if (Option.isSome(cancelled)) active.get(key(cancelled.value.requestId))?.abort();

            return new Response(null, { status: 202 });
          }

          const controller = new AbortController();
          const id = message.value.id;

          if (id !== undefined) active.set(key(id), controller);

          return answer(
            () =>
              responseFor(
                caller,
                message.value,
                commands,
                started,
                {
                  visualize: url.searchParams.get("visuals") !== "off",
                  preloadLead: url.searchParams.get("preload") === "lead",
                  liveMemoryBinding: () => tokens.authenticateNow(token),
                },
                AbortSignal.any([request.signal, controller.signal]),
                () => server.timeout(request, 0)
              ),
            id
          ).finally(() => {
            if (id !== undefined && active.get(key(id)) === controller) active.delete(key(id));
          });
        },
        error: () => new Response("MCP request failed", { status: 500 }),
      });

    const server = yield* Effect.acquireRelease(bind(port, serve, tokens.listenPort), (listener) =>
      Effect.promise(async () => {
        await listener.stop(true);
      })
    );

    // Polaris's own notifications share `notify`'s window (constellation/attention.ts).
    return { origin: `http://127.0.0.1:${server.port}`, notifications };
  });

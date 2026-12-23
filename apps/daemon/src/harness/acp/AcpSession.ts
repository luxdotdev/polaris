/**
 * One Agent Session as one ACP session on the Harness's agent process.
 * Starts (`session/new`) or resumes (`session/resume`, else `session/load` with
 * its replay dropped) the session, runs each Turn as a `session/prompt`, and
 * translates the agent's updates, permission requests and questions into `HarnessEvent`s.
 */
import { homedir } from "node:os";
import {
  type ApprovalDecision,
  harnessEntry,
  type PermissionMode,
  RequestId,
  type TurnId,
} from "@polaris/protocol";
import {
  Cause,
  Deferred,
  type Duration,
  Effect,
  Exit,
  Match,
  Option,
  Queue,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import {
  HarnessError,
  HarnessEvent,
  unsubmitted,
  type HarnessSession,
  type OpenOptions,
  type TurnDelivery,
  type TurnInput,
} from "../HarnessDriver.ts";
import type { ToolServers } from "../toolServers.ts";
import { sessionAttachments } from "../../constellation/skills/preamble.ts";
import { ownerControls, type AgentConnection, type StopConnection } from "./AgentConnection.ts";
import { BrowserApprovals } from "../../cli/mcpGateway/browserIdentity.ts";
import type { BridgeFiles } from "./bridgeFiles.ts";
import { acpMcpServers } from "./mcpServers.ts";
import type { AcpCommands } from "./commands.ts";
import { fxCommandReplay } from "./fxCommandReplay.ts";
import { fxProviderJournal } from "./fxProviderJournal.ts";
import { logFxDiagnostic } from "./fxDiagnostics.ts";
import { fxPromptRetry, fxRetryItem } from "./fxPromptRetry.ts";
import type { FxCommandOutput } from "./fxCommandResult.ts";
import type { AcpHarness } from "./harnesses.ts";
import { elicitationCancelled, elicitationPrompt, elicitationResponse } from "./elicitation.ts";
import { configChange, effortOption, modelOption } from "./models.ts";
import { isModeConfig, sessionMode } from "./sessionMode.ts";
import type { museLimitReader } from "./museLimits.ts";
import { musePreApprovalServers } from "./museMcp.ts";
import { requireMuseCursor, requireMuseWorkspace } from "./museTrust.ts";
import { permissionPolicy, permissionDeclined } from "./permissions.ts";
import { promptBlocks, promptFailure } from "./prompt.ts";
import * as P from "./protocol.ts";

import { newTranslator } from "./translate.ts";

export interface SessionSettings {
  readonly permissionMode: PermissionMode;
  readonly model: string | null;
}

export interface SessionConfig {
  readonly harness: AcpHarness;
  readonly acquireAgent: (
    settings: SessionSettings,
    mcpServers: ReadonlyArray<P.McpServerStdio>,
    onSpawn: (stop: Effect.Effect<void>) => Effect.Effect<void>
  ) => Effect.Effect<
    { readonly conn: AgentConnection; readonly path: string },
    HarnessError,
    Scope.Scope
  >;
  /** Admit no other lease while closing the last session on this process. */
  readonly stopConnection?: StopConnection;
  /** Where the commands the session reports go (`commands.ts`). */
  readonly commands?: AcpCommands;
  /** Where the session's stdio bridge entries keep their URLs (`bridgeFiles.ts`). */
  readonly bridge: BridgeFiles;
  /** The Daemon's own MCP servers a session that isn't read-only gets. */
  readonly toolServers?: ToolServers;
  readonly limits?: ReturnType<typeof museLimitReader> | undefined;
  /** How long a capped legacy mode waits for confirmation after `session/set_mode`; injectable for tests. */
  readonly legacyModeTimeout?: Duration.Input | undefined;
}

/** A permission request or a question the agent waits on. */
interface PendingApproval {
  readonly rpcId: P.RpcId;
  readonly turnId: TurnId;
  /** The agent's answer for a decision. */
  readonly resolve: (decision: ApprovalDecision) => P.ClientResponse;
  /** What a withdrawn request is answered with. */
  readonly cancelled: P.ClientResponse;
}

const decodeUpdate = Schema.decodeUnknownOption(P.SessionUpdate);

const decodeCommands = Schema.decodeUnknownOption(P.AvailableCommandsUpdate);

const decodePermission = Schema.decodeUnknownOption(P.RequestPermissionParams);

const decodeElicitation = Schema.decodeUnknownOption(P.ElicitationParams);

const permissionCancelled: P.PermissionResponse = { outcome: { outcome: "cancelled" } };

const decodeNew = Schema.decodeUnknownEffect(P.NewSessionResponse);

const decodeLoad = Schema.decodeUnknownEffect(P.LoadSessionResponse);

const decodePrompt = Schema.decodeUnknownOption(P.PromptResponse);

/** How a Turn ends, as `TurnEnded` carries it. */
interface TurnEnd {
  readonly status: "completed" | "interrupted" | "failed";
  readonly error: string | null;
}

/** How a `session/prompt` that returned ends the Turn. */
const turnEnd = (name: string, stopReason: string): TurnEnd => {
  switch (stopReason) {
    case "end_turn":
      return { status: "completed", error: null };
    case "cancelled":
      return { status: "interrupted", error: null };
    case "max_tokens":
      return { status: "failed", error: `${name} ran out of output tokens` };
    case "max_turn_requests":
      return {
        status: "failed",
        error: `${name} reached its limit of model requests for one Turn`,
      };
    case "refusal":
      return { status: "failed", error: `${name} refused to continue` };
    default:
      return { status: "completed", error: null };
  }
};

const harnessError = (harness: AcpHarness, message: string, cause?: unknown) =>
  new HarnessError(
    cause === undefined
      ? { harness: harness.kind, message }
      : { harness: harness.kind, message, cause }
  );

/** `session/new`; an agent that answers "auth required" isn't signed in (ADR 0001: it signs in itself). */
export const newSession = (
  conn: AgentConnection,
  harness: AcpHarness,
  params: P.ClientParams["session/new"]
) => {
  const entry = harnessEntry(harness.kind);
  const name = entry?.name ?? harness.kind;

  return conn.call("session/new", params).pipe(
    Effect.catchTag("AgentRpcError", (e) =>
      Effect.fail(
        e.code === P.ErrorCode.authRequired
          ? harnessError(
              harness,
              `${name} isn't signed in on this host. ${entry?.setup.signIn ?? ""}`.trim(),
              e
            )
          : harnessError(harness, `session/new: ${e.message}`, e)
      )
    ),
    Effect.flatMap((result) =>
      Effect.mapError(decodeNew(result), (e) =>
        harnessError(harness, `Unexpected session/new response from ${name}`, e)
      )
    )
  );
};

export interface AcpOpenOptions extends OpenOptions {
  /** A Polaris Subagent cannot rely on best-effort native permission settings (ADR 0143). */
  readonly requireNativePermissionMode?: boolean;
}

export const openSession = (
  config: SessionConfig,
  options: AcpOpenOptions
): Effect.Effect<HarnessSession, HarnessError, Scope.Scope> =>
  Effect.gen(function* () {
    const { harness } = config;
    const name = harnessEntry(harness.kind)?.name ?? harness.kind;
    const fail = (message: string, cause?: unknown) => harnessError(harness, message, cause);
    const modeOnArgv = harness.processPerSession === true && harness.modeOnArgv === true;
    const capped = options.requireNativePermissionMode === true;

    const validateModel = (model: string | null) =>
      harness.processPerSession &&
      model !== null &&
      (harness.modeOnArgv || harness.sessionArgs) &&
      (model.length === 0 || model.startsWith("-"))
        ? Effect.fail(fail("The Model id must be nonempty and must not start with '-'"))
        : Effect.void;

    yield* validateModel(options.model);
    const scope = yield* Effect.scope;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    const events = yield* Queue.unbounded<HarnessEvent, Cause.Done>();
    const turnLock = yield* Semaphore.make(1);
    const emit = (event: HarnessEvent) => void Queue.offerUnsafe(events, event);

    let configOptions: ReadonlyArray<P.ConfigOption> = [];
    let modes: P.ModeState | null = null;
    const legacyModeReports = new Set<(modeId: string) => void>();
    let permissionMode = options.permissionMode;
    let activeTurn: TurnId | null = null;
    let committedPermissionMode: TurnDelivery["permissionMode"] | undefined;
    const pending = new Map<RequestId, PendingApproval>();
    /** The MCP server names this session was handed; set once they are built, before any Turn. */
    let injected: ReadonlySet<string> = new Set();
    let readFxOutput: FxCommandOutput | undefined;
    let fxRetry: ReturnType<typeof fxPromptRetry> | undefined;
    let fxJournal: ReturnType<typeof fxProviderJournal> | undefined;

    const observeConfigOptions = (next: ReadonlyArray<P.ConfigOption>) => {
      configOptions = next;

      // Don't fall back to stale legacy state after the agent starts reporting mode as config.
      if (capped && next.some(isModeConfig)) modes = null;
    };

    const translator = newTranslator(options.cwd, {
      harness: harness.kind,
      get injected() {
        return injected;
      },
      fxOutput: (result) => readFxOutput?.(result) ?? null,
      emit,
      onModeChanged: (modeId) => {
        if (modes !== null) modes = { ...modes, currentModeId: modeId };

        if (capped)
          configOptions = configOptions.map((o) =>
            isModeConfig(o) ? { ...o, currentValue: modeId } : o
          );

        for (const listener of legacyModeReports) listener(modeId);
      },
      onConfigOptions: observeConfigOptions,
      onDiagnostic: (text) => void runFork(logFxDiagnostic(options.sessionId, text)),
    });

    const browserApprovals = new BrowserApprovals();

    const requestPermission = (
      conn: AgentConnection,
      rpcId: P.RpcId,
      params: P.RequestPermissionParams,
      turnId: TurnId,
      mode: PermissionMode
    ) => {
      const announced = translator.announcedToolCall(params.toolCall.toolCallId);
      translator.toolCall(turnId, params.toolCall);

      const policy = permissionPolicy(harness, mode, params, announced, injected, browserApprovals);

      if (policy.once !== null) return conn.respond(rpcId, policy.once);
      const requestId = RequestId.make(crypto.randomUUID());
      pending.set(requestId, {
        rpcId,
        turnId,
        cancelled: permissionCancelled,
        resolve: (decision) => {
          const response = policy.resolve(decision);

          if (permissionDeclined(params.options, response)) {
            fxRetry?.deny();
            translator.decline(turnId, params.toolCall.toolCallId);
          }

          return response;
        },
      });
      emit(
        HarnessEvent.ApprovalRequested({
          turnId,
          requestId,
          ...policy.describe(),
          options: [],
        })
      );

      return Effect.void;
    };

    const onPermission = (
      conn: AgentConnection,
      rpcId: P.RpcId,
      params: P.RequestPermissionParams
    ) => {
      const turnId = activeTurn;

      if (turnId === null) return conn.respond(rpcId, permissionCancelled);

      if (fxRetry?.waiting()) {
        fxRetry.deny();

        return conn.respond(rpcId, permissionCancelled);
      }

      if (committedPermissionMode === undefined)
        return requestPermission(conn, rpcId, params, turnId, permissionMode);

      return Effect.flatMap(committedPermissionMode, (mode) =>
        mode !== null && activeTurn === turnId
          ? requestPermission(conn, rpcId, params, turnId, mode)
          : conn.respond(rpcId, permissionCancelled)
      );
    };

    /** A form the agent asks the user to fill in becomes a question (Needs You). */
    const onElicitation = (conn: AgentConnection, rpcId: P.RpcId, params: P.ElicitationParams) => {
      const turnId = activeTurn;

      if (turnId === null) return conn.respond(rpcId, elicitationCancelled);

      // Only form mode is offered in `initialize`.
      if (params.mode !== "form") return conn.respond(rpcId, { action: "decline" });
      const requestId = RequestId.make(crypto.randomUUID());
      pending.set(requestId, {
        rpcId,
        turnId,
        cancelled: elicitationCancelled,
        resolve: (decision) => elicitationResponse(params, decision),
      });
      emit(HarnessEvent.ApprovalRequested({ turnId, requestId, ...elicitationPrompt(params) }));

      return Effect.void;
    };

    const refuse = (conn: AgentConnection, rpcId: P.RpcId, method: string) =>
      conn.respondError(rpcId, P.ErrorCode.methodNotFound, `Polaris does not handle ${method}`);

    const onRequest = (
      conn: AgentConnection,
      rpcId: P.RpcId,
      method: string,
      params: P.RpcPayload
    ) => {
      const handled = Match.value(method).pipe(
        Match.when("session/request_permission", () =>
          Option.map(decodePermission(params), (p) => onPermission(conn, rpcId, p))
        ),
        Match.when("elicitation/create", () =>
          Option.map(decodeElicitation(params), (p) => onElicitation(conn, rpcId, p))
        ),
        Match.orElse(() => Option.none())
      );

      Effect.runFork(Effect.ignore(Option.getOrElse(handled, () => refuse(conn, rpcId, method))));
    };

    const route = (conn: AgentConnection, sessionId: string, isReplaying: () => boolean) => {
      if (harness.kind === "fx") {
        const home = harness.configDir(process.env, homedir());
        readFxOutput = fxCommandReplay(home, sessionId);
        fxJournal = fxProviderJournal(home, sessionId);
      }

      return conn.route(sessionId, {
        onUpdate: (raw) => {
          const update = decodeUpdate(raw);

          if (Option.isSome(update) && !isReplaying()) translator.update(activeTurn, update.value);

          const commands = decodeCommands(raw);

          if (Option.isSome(commands))
            config.commands?.record(options.cwd, commands.value, harness.hiddenCommands);
        },
        onRequest: (id, method, params) => onRequest(conn, id, method, params),
        onCursorTodos: (update) => {
          if (activeTurn !== null && !isReplaying())
            translator.updateCursorTodos(activeTurn, update);
        },
      });
    };

    // --- Start or resume -------------------------------------------------
    // Rebuilt on every open: a resumed session gets its MCP servers and context again.
    const polaris = yield* acpMcpServers(config.bridge, config.toolServers ?? {}, harness, options);

    const mcpServers = yield* Effect.forEach(polaris.mcpServers, (server) =>
      harness.mcpLaunch !== undefined && server.env.length > 0
        ? config.bridge
            .holdStdio(options.sessionId, server)
            .pipe(
              Effect.mapError(() => fail("Could not write the MCP server's private launch file"))
            )
        : Effect.succeed(server)
    );

    const sessionParamsFor = (cwd: string): P.ClientParams["session/new"] => ({
      cwd,
      mcpServers: harness.mcpLaunch === undefined ? mcpServers : [],
      ...(harness.kind === "fx" &&
        sessionAttachments(options).some((attachment) => attachment.role === "Worker") && {
          _meta: { fx: { profileMcpServers: true } },
        }),
    });

    const injectedNames = mcpServers.map((server) => server.name);
    const isMuse = harness.kind === "muse";
    const museWorkspace = isMuse ? requireMuseWorkspace(options.cwd) : Effect.succeed(options.cwd);

    const confirmWorkspace = (cwd: string) =>
      Effect.flatMap(museWorkspace, (current) =>
        current === cwd ? Effect.void : Effect.fail(fail("This folder changed. Try again."))
      );

    const prepareOpen = (conn: AgentConnection, cwd: string, cursor: string | null) =>
      Effect.gen(function* () {
        injected = isMuse ? yield* musePreApprovalServers(injectedNames) : new Set(injectedNames);

        if (!isMuse) return;

        if (cursor !== null) yield* requireMuseCursor(conn, cwd, cursor);
        yield* confirmWorkspace(cwd);
      });

    const openOn = (conn: AgentConnection, cwd: string, cursor: string | null) =>
      Effect.gen(function* () {
        yield* prepareOpen(conn, cwd, cursor);
        const sessionParams = sessionParamsFor(cwd);
        const caps = conn.initialize.agentCapabilities;
        const canResume = caps?.sessionCapabilities?.resume != null;
        const canLoad = caps?.loadSession === true;

        if (cursor === null || (!canResume && !canLoad)) {
          if (cursor !== null && (modeOnArgv || isMuse))
            return yield* fail(`${name} cannot resume this session after restart`);
          const session = yield* newSession(conn, harness, sessionParams);
          yield* route(conn, session.sessionId, () => false);

          return session;
        }

        const params = { sessionId: cursor, ...sessionParams };
        let replaying = !canResume;
        yield* route(conn, cursor, () => replaying);

        const result = yield* conn
          .request(canResume ? "session/resume" : "session/load", params)
          .pipe(Effect.ensuring(Effect.sync(() => (replaying = false))));

        const setup = yield* Effect.mapError(decodeLoad(result), (e) =>
          fail(`Unexpected resume response from ${name}`, e)
        );

        return { sessionId: cursor, ...setup };
      });

    const withdraw = (conn: AgentConnection, filter: (approval: PendingApproval) => boolean) =>
      Effect.forEach([...pending], ([requestId, approval]) => {
        if (!filter(approval)) return Effect.void;
        pending.delete(requestId);
        emit(HarnessEvent.ApprovalWithdrawn({ requestId }));

        return Effect.ignore(conn.respond(approval.rpcId, approval.cancelled));
      });

    const cancel = (conn: AgentConnection, sessionId: string, turnId: TurnId) =>
      conn
        .notify("session/cancel", { sessionId })
        .pipe(Effect.andThen(withdraw(conn, (approval) => approval.turnId === turnId)));

    let finished = false;

    const finish = (error: string | null) => {
      if (finished) return;
      finished = true;
      fxRetry?.stop();
      emit(HarnessEvent.Exited({ error }));
      Queue.endUnsafe(events);
    };

    yield* Effect.addFinalizer(() => Effect.sync(() => finish(null)));

    let stopProcess = Effect.void;
    let shuttingDown = false;
    let modeStopReason: string | null = null;

    const signalShutdown = Effect.suspend(() => {
      shuttingDown = true;
      fxRetry?.stop();

      return stopProcess;
    });

    const onSpawn = (stop: Effect.Effect<void>) =>
      Effect.suspend(() => {
        stopProcess = stop;

        return shuttingDown ? stop : Effect.void;
      });

    const connect = (settings: SessionSettings, cursor: string | null) =>
      Effect.gen(function* () {
        if (shuttingDown) return yield* fail(`${name} is shutting down`);
        const connectionScope = yield* Scope.fork(scope);

        const open = Effect.gen(function* () {
          const cwd = yield* museWorkspace;
          const { conn, path } = yield* config.acquireAgent(settings, mcpServers, onSpawn);
          const session = yield* openOn(conn, cwd, cursor);
          const { sessionId } = session;
          modes = session.modes ?? null;
          observeConfigOptions(session.configOptions ?? []);

          yield* Effect.addFinalizer(() =>
            Effect.gen(function* () {
              if (activeTurn !== null) yield* Effect.ignore(cancel(conn, sessionId, activeTurn));
              yield* conn.closeSession(sessionId);
            })
          );

          // Closing this scope for replacement retires the exit watcher before the process stops.
          yield* Deferred.await(conn.closed).pipe(
            Effect.tap((reason) => Effect.sync(() => finish(reason ?? modeStopReason))),
            Effect.forkScoped
          );

          return { conn, path, sessionId, settings, cwd, scope: connectionScope };
        });

        return yield* Scope.provide(connectionScope)(open).pipe(
          Effect.onError(() => Scope.close(connectionScope, Exit.void))
        );
      });

    const reconnect = <A>(
      work: Effect.Effect<A, HarnessError>,
      delivery: TurnDelivery | undefined
    ) => {
      if (delivery === undefined) return work;

      const stopped = new HarnessError({
        harness: harness.kind,
        message: "Stopped while reconnecting the Harness",
        reconnectStopped: true,
      });

      return Effect.raceFirst(work, Effect.andThen(delivery.awaitStop, stopped)).pipe(
        Effect.catch((error) =>
          Effect.flatMap(delivery.stopRequested, (requested) =>
            Effect.fail(requested ? stopped : error)
          )
        )
      );
    };

    if (modeOnArgv) options.delivery?.selectArgvMode(permissionMode);

    let agent = yield* reconnect(
      connect({ permissionMode, model: options.model }, options.resumeCursor),
      modeOnArgv ? options.delivery : undefined
    );

    emit(HarnessEvent.CursorAssigned({ cursor: agent.sessionId }));

    const replaceAgent = (settings: SessionSettings) =>
      Effect.gen(function* () {
        const previous = agent;
        yield* Scope.close(previous.scope, Exit.void);
        yield* previous.conn.awaitExit.pipe(
          Effect.timeout("2 seconds"),
          Effect.mapError(() => fail(`${name} did not stop before restarting the session`))
        );

        return yield* connect(settings, previous.sessionId).pipe(
          Effect.timeout("30 seconds"),
          Effect.catchTag("TimeoutError", () =>
            Effect.fail(fail(`${name} did not reopen the session`))
          )
        );
      });

    const restartForSettings = (model: string | null, delivery: TurnDelivery | undefined) =>
      Effect.gen(function* () {
        const settings = { permissionMode, model };
        delivery?.selectArgvMode(settings.permissionMode);

        if (
          agent.settings.permissionMode === settings.permissionMode &&
          agent.settings.model === model
        )
          return;

        yield* validateModel(model);

        const replacement = yield* reconnect(replaceAgent(settings), delivery).pipe(
          Effect.onError((cause) =>
            Effect.sync(() => {
              const error = Option.getOrUndefined(Cause.findErrorOption(cause));

              if (!error?.reconnectStopped) finish(Cause.prettyErrors(cause)[0]?.message ?? null);
            })
          ),
          // Exited reports other failures once. The Engine's Stop reactor settles cancellation.
          Effect.catch((error) =>
            error.reconnectStopped ? Effect.fail(error) : Effect.succeed(null)
          )
        );

        if (replacement === null) return;
        agent = replacement;
      });

    // --- Settings ----------------------------------------------------------
    const setConfig = (change: { readonly configId: string; readonly value: string } | null) =>
      change === null
        ? Effect.void
        : agent.conn
            .request("session/set_config_option", {
              sessionId: agent.sessionId,
              ...change,
            } satisfies P.ClientParams["session/set_config_option"])
            .pipe(
              Effect.flatMap((result) =>
                Schema.decodeUnknownEffect(P.SetConfigOptionResponse)(result)
              ),
              Effect.tap((result) => Effect.sync(() => observeConfigOptions(result.configOptions))),
              Effect.mapError((e) =>
                fail(`${name} rejected ${change.configId} = ${change.value}`, e)
              ),
              Effect.asVoid
            );

    const nativeMode = sessionMode({
      harness,
      name,
      capped,
      onArgv: modeOnArgv,
      fail,
      configOptions: () => configOptions,
      modes: () => modes,
      setConfig,
      rememberLegacyMode: (id) =>
        translator.update(null, { sessionUpdate: "current_mode_update", currentModeId: id }),
      observeLegacyMode: (listener) => {
        legacyModeReports.add(listener);

        return () => void legacyModeReports.delete(listener);
      },
      legacyModeTimeout: config.legacyModeTimeout,
    });

    const applyPermissionMode = Effect.suspend(() => nativeMode.apply(permissionMode, agent));

    /** Model first: a Model's effort choices can change with it. */
    const applyModel = (model: string | null, effort: string | null) =>
      Effect.suspend(() =>
        modeOnArgv
          ? Effect.void
          : setConfig(configChange(modelOption(configOptions, harness.modelOptionId), model))
      ).pipe(
        Effect.andThen(
          Effect.suspend(() => setConfig(configChange(effortOption(configOptions), effort)))
        )
      );

    if (!modeOnArgv && !nativeMode.required(permissionMode))
      yield* harness.requireMode ? applyPermissionMode : Effect.ignore(applyPermissionMode);
    yield* applyModel(options.model, options.effort);

    if (nativeMode.required(permissionMode)) yield* applyPermissionMode;
    yield* config.limits?.open(agent.path) ?? Effect.void;

    // --- Turns -------------------------------------------------------------
    const endTurn = (turnId: TurnId, end: TurnEnd) =>
      Effect.gen(function* () {
        if (activeTurn !== turnId) return;
        yield* withdraw(agent.conn, (approval) => approval.turnId === turnId);
        translator.endTurn(turnId);
        activeTurn = null;
        fxRetry = undefined;
        emit(HarnessEvent.TurnEnded({ turnId, ...end }));
        yield* config.limits?.afterTurn(agent.path, end.error) ?? Effect.void;
      });

    let preamble: P.PromptBlock[] = [{ type: "text", text: polaris.context }];

    const workerGuards = sessionAttachments(options).flatMap((attachment) =>
      attachment.workerRetryGuard === undefined ? [] : [attachment.workerRetryGuard]
    );

    const confirmPromptMode = (delivery: TurnDelivery | undefined) =>
      capped
        ? Effect.gen(function* () {
            const mode = delivery === undefined ? permissionMode : yield* delivery.permissionMode;

            if (mode === null) return yield* fail("The Turn can no longer be sent");
            const refusal = nativeMode.refusal(mode);

            if (refusal !== null) return yield* refusal;
          })
        : Effect.void;

    const prompt = (
      turnId: TurnId,
      blocks: ReadonlyArray<P.PromptBlock>,
      canDeliver: Effect.Effect<boolean>,
      delivery: TurnDelivery | undefined
    ) => {
      const { conn, sessionId } = agent;
      const confirmed = confirmPromptMode(delivery);

      if (fxRetry === undefined || fxJournal === undefined)
        return confirmed.pipe(
          Effect.andThen(conn.request("session/prompt", { sessionId, prompt: [...blocks] })),
          Effect.map(Option.some)
        );

      return fxRetry
        .run(blocks, {
          journal: fxJournal,
          prompt: (content) =>
            confirmed.pipe(
              Effect.andThen(conn.call("session/prompt", { sessionId, prompt: [...content] }))
            ),
          canDeliver,
          awaitStop: delivery?.awaitStop ?? Effect.never,
          guards: Effect.gen(function* () {
            const attempt = yield* delivery?.retryGuard ?? Effect.succeed(null);
            const bindings = yield* Effect.all(workerGuards);

            return attempt === null ? bindings : [...bindings, attempt];
          }),
          noPendingApprovals: () => pending.size === 0,
          onRetry: (count) => {
            translator.endTurn(turnId);
            emit(HarnessEvent.ItemCompleted({ turnId, item: fxRetryItem(turnId, count) }));
          },
        })
        .pipe(
          Effect.catchTag("AgentRpcError", (error) =>
            Effect.fail(fail(`session/prompt: ${error.message} (code ${error.code})`, error))
          )
        );
    };

    const interrupted: TurnEnd = { status: "interrupted", error: null };

    const runPrompt = (
      input: TurnInput,
      blocks: ReadonlyArray<P.PromptBlock>,
      canDeliver: Effect.Effect<boolean>,
      delivery: TurnDelivery | undefined
    ) =>
      Effect.gen(function* () {
        if (!(yield* canDeliver) || shuttingDown || fxRetry?.isStopped())
          return yield* endTurn(input.turnId, interrupted);

        const context = preamble;
        preamble = [];
        emit(HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt }));

        const end = yield* prompt(input.turnId, [...context, ...blocks], canDeliver, delivery).pipe(
          Effect.map((result) =>
            Option.match(result, {
              onNone: () => interrupted,
              onSome: (payload) =>
                turnEnd(name, Option.getOrNull(decodePrompt(payload))?.stopReason ?? "end_turn"),
            })
          ),
          Effect.orElseSucceed(promptFailure)
        );

        if (end === null) return;
        const ready = (yield* canDeliver) && !fxRetry?.isStopped();

        if (modeStopReason === null) yield* endTurn(input.turnId, ready ? end : interrupted);
      });

    const sendTurn = (input: TurnInput, delivery?: TurnDelivery) =>
      turnLock
        .withPermit(
          Effect.gen(function* () {
            if (finished) return yield* fail(`${name} is no longer running`);

            if (activeTurn !== null)
              return yield* fail("A Turn is already in progress; interrupt it first");

            const committedDelivery = modeOnArgv || capped ? delivery?.canDeliver : undefined;
            const canDeliver = committedDelivery ?? Effect.succeed(true);

            if (modeOnArgv) yield* restartForSettings(input.model, delivery);

            if (finished) return;
            yield* applyModel(input.model, input.effort);

            // For argv modes, the prompt guard reports refusal from the replacement owner.
            if (harness.requireMode || (!modeOnArgv && nativeMode.required(permissionMode)))
              yield* applyPermissionMode;

            // Read before the Turn starts: nothing waits between its start and `session/prompt`.
            const inlineImages =
              agent.conn.initialize.agentCapabilities?.promptCapabilities?.image === true;

            const blocks = yield* promptBlocks(input.prompt, input.attachments, inlineImages);
            committedPermissionMode = delivery?.permissionMode;
            activeTurn = input.turnId;
            fxRetry = harness.kind === "fx" ? fxPromptRetry() : undefined;

            // Check for a committed Stop and write the prompt before reacting to session/cancel.
            yield* Effect.forkIn(runPrompt(input, blocks, canDeliver, delivery), scope, {
              startImmediately: true,
            });
          })
        )
        .pipe(Effect.mapError(unsubmitted));

    const interrupt = Effect.suspend(() =>
      activeTurn === null || fxRetry?.stop()
        ? Effect.void
        : cancel(agent.conn, agent.sessionId, activeTurn)
    );

    const respond = (requestId: RequestId, decision: ApprovalDecision) =>
      Effect.gen(function* () {
        const approval = pending.get(requestId);

        if (approval === undefined)
          return yield* fail(`No open ${name} request ${requestId}; it may have been resolved`);
        pending.delete(requestId);
        yield* agent.conn.respond(approval.rpcId, approval.resolve(decision));
      });

    const confirmLiveDowngrade = applyPermissionMode.pipe(
      Effect.timeout("2 seconds"),
      Effect.catchTag("TimeoutError", () => Effect.fail(fail(`${name} did not confirm auto`))),
      Effect.tapError(() =>
        Effect.suspend(() => {
          if (activeTurn === null) return Effect.void;
          modeStopReason = `${name} did not confirm auto. Polaris stopped the turn.`;

          return signalShutdown;
        })
      )
    );

    return {
      events: Stream.fromQueue(events),
      signalShutdown: harness.processPerSession ? signalShutdown : undefined,
      sendTurn,
      steer: () => Effect.fail(fail(`${name} can't take guidance mid-Turn; wait or interrupt`)),
      interrupt,
      ...ownerControls(() => agent.conn, config.stopConnection),
      respond,
      setPermissionMode: (mode) =>
        Effect.suspend(() => {
          const refused = harness.refusedModes?.[mode];

          // The Harness's mode and Polaris's answers stay as they were.
          if (refused !== undefined) return Effect.fail(fail(refused));

          const liveDowngrade =
            harness.kind === "muse" &&
            activeTurn !== null &&
            permissionMode === "full-access" &&
            mode === "auto";

          permissionMode = mode;

          // On argv this stages the next launch. Only the reopened session can confirm the mode.
          if (modeOnArgv) return Effect.void;

          return liveDowngrade ? confirmLiveDowngrade : applyPermissionMode;
        }),
      ...(modeOnArgv && {
        runningPermissionMode: () =>
          activeTurn === null ? null : { turnId: activeTurn, mode: agent.settings.permissionMode },
      }),
      terminalCommand: Effect.gen(function* () {
        if (harness.resumeArgs === null)
          return yield* fail(`${name} can't reopen this session in its own terminal`);

        if (isMuse) yield* confirmWorkspace(agent.cwd);

        return [agent.path, ...harness.resumeArgs(agent.sessionId)];
      }),
    } satisfies HarnessSession;
  });

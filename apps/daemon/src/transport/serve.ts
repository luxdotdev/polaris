import { SessionStartRpcHandlers } from "../mcp/sessions/startRpc.ts";
import { limitSourceSettings } from "../usage/sources/settings.ts";
import { SettingsRpcHandlers } from "../settings/rpc.ts";
import { TelemetryRpcHandlers } from "../rpc/telemetry.ts";
import { DaemonTelemetryLive } from "../telemetry/send/index.ts";
import { SharedMemoryRpcHandlers } from "../sharedMemory/rpc.ts";
import { lazySharedMemory } from "./lazySharedMemory.ts";
import { ClientSettings, ClientSettingsRpcHandlers } from "../clientSettings/index.ts";
import { SuggestedReplyPreference } from "../engine/suggestedReplyPreference.ts";
import { lazySuggestedReplies } from "../suggestedReply/lazy.ts";
import { AsideAnswering } from "../aside/answering.ts";
import { AsideRpcHandlers } from "../aside/rpc.ts";
import { Asides } from "../aside/service.ts";
import { lazyData, lazyDataHandlers } from "./lazyData.ts";
import { lazyTraces, lazyTraceHandlers } from "./lazyTraces.ts";
import { lazyRequestHandlers, lazyRequests } from "./lazyRequests.ts";
import { lazyExposure, lazyExposureHandlers } from "./lazyExposure.ts";
import { lazyVulnerabilities, lazyVulnerabilityHandlers } from "./lazyVulnerabilities.ts";
import {
  ComputerUseLoads,
  lazyComputerUse,
  lazyComputerUseHandlers,
  lazyPreviewHandlers,
} from "./lazyComputerUse.ts";
import { livePreview, PREVIEW_CAPABILITY } from "../computerUse/preview/group.ts";
import { selfTraceExport } from "../traces/self/export.ts";
import { selfTracer } from "../traces/self/tracer.ts";
import { PredictionCapabilityLive } from "../prediction/capability.ts";
import { PredictionServerLive } from "../prediction/server.ts";
/**
 * `polaris serve`: run the Daemon until SIGINT / SIGTERM.
 *
 * Handler layers from other Daemon modules are added to `daemonHandlers`
 * below as they land; `startServer` falls back to placeholders for the rest.
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import { supportsTrash } from "../files/trash.ts";
import { hostPlatform } from "../platform/index.ts";
import { simulatorCapable } from "../simulator/service.ts";
import { lazySimulator, SimulatorRpcHandlers } from "./lazySimulator.ts";
import {
  type Capability,
  HARNESS_CATALOGUE,
  PLAN_LIMIT_TOOLS_CAPABILITY,
  PRODUCT_TELEMETRY_CAPABILITY,
  SHARED_MEMORY_CAPABILITY,
} from "@polaris/protocol";
import { selfTraceLogger } from "@polaris/client/selfTraces/logger";
import { Deferred, Effect, Layer, Logger } from "effect";
import { AttachmentRpcsLive } from "../attachments/AttachmentRpcs.ts";
import { AttachmentStoreLive } from "../attachments/AttachmentStore.ts";
import { ConstellationLiveness } from "../constellation/liveness.ts";
import { ConstellationHarness } from "../constellation/composition/attachments.ts";
import { lazyConstellationHandlers, lazyHostResources } from "./lazy.ts";
import { installDebugHooks, reportStartupModules } from "../debug.ts";
import { Engine } from "../engine/Engine.ts";
import { WorkspaceStartTrust } from "../workspaces/startTrust.ts";
import { authorizeSessionActor } from "../engine/sessionActor.ts";
import { EngineRpcHandlers } from "../engine/rpc.ts";
import { VisualsRpcHandlers } from "../visuals/index.ts";
import { DesktopInspection } from "../mcp/inspection/relay.ts";
import { InspectionRpcHandlers } from "../mcp/inspection/rpc.ts";
import { DeveloperModeLive, DeveloperModeRpcHandlers } from "../developerMode/index.ts";
import { RestartRpcHandlers } from "../engine/restartRpc.ts";
import { DiagnosticsRpcHandlers } from "../diagnostics/index.ts";
import { Continuity, ContinuityRpcsLive } from "../continuity/index.ts";
import { FileSearchLive } from "../files/FileSearch.ts";
import { PredictionRpcsLive } from "../prediction/index.ts";
import { InlineRpcsLive } from "../inline/index.ts";
import { CommitMessageRpcsLive } from "../commitMessage/index.ts";
import { FilesRpcsLive } from "../files/FilesRpcs.ts";
import { CheckpointsLive } from "../git/Checkpoints.ts";
import { GitRpcsLive } from "../git/GitRpcs.ts";
import { OriginRpcsLive, Origins } from "../origins/service.ts";
import { ReviewCheckoutGitLive } from "../git/ReviewCheckoutGit.ts";
import { ReviewReadRpcsLive } from "../review/ReviewRpcs.ts";
import { ReviewerPolicyLive } from "../reviewer/policy.ts";
import { ReviewerRpcsLive } from "../reviewer/ReviewerRpcs.ts";
import { ReviewerSessions } from "../reviewer/sessions.ts";
import { RulesLive } from "../rules/index.ts";
import { WorktreeTrackerLive } from "../git/WorktreeTracker.ts";
import { Availability, AvailabilityRpcsLive } from "../harness/availability/index.ts";
import { HarnessModelLists, HarnessRpcsLive } from "../harness/HarnessRpcs.ts";
import { RemoteAgentServing } from "../remoteAgents/serve.ts";
import { latestRolloutLimits, PlanLimitReporter } from "../harness/limits/index.ts";
import { HarnessRegistryLive } from "../harness/registry.ts";
import { BrowserMcp } from "../harness/browser/index.ts";
import { DesktopMcp } from "../harness/desktop/service.ts";
import { AgentBrowser } from "../install/agentBrowser/index.ts";
import { releaseMemory, releaseWhenQuiet } from "../memory/index.ts";
import { userPath } from "../service/userPath.ts";
import { takeHandoff } from "../service/upgrade.ts";
import { EventStore } from "../store/EventStore.ts";
import { liveSharedMemoryEligibility } from "../sharedMemory/sessionEligibility.ts";
import { TerminalRpcsLive } from "../terminal/TerminalRpcs.ts";
import { TerminalsDaemonLive } from "../terminal/Terminals.ts";
import { UsageRpcsLive } from "../usage/UsageRpcs.ts";
import { UsageSessions } from "../usage/sessions.ts";
import { ResourceRpcsLive } from "../resources/rpc.ts";
import { HostStats, HostStatsRpcsLive } from "../hostStats/index.ts";
import { TracingSkillRpcsLive } from "../traces/skill/index.ts";
import { paths } from "../paths.ts";
import { daemonLogger, outputRotation } from "../service/outputLog.ts";
import { redactedLogger } from "../secrets/liveRedaction.ts";
import { startServer } from "./server.ts";
import { DaemonListening } from "./listening.ts";
import { ByteStreamRpcsLive } from "./byteStreams.ts";
import {
  BrowserHosting,
  browserHostingSlot,
  ByteStreamQuota,
  CdpRelay,
  HostAddressStreams,
} from "../browser/index.ts";
import { configuredGatewayPort } from "../gateway/index.ts";
import {
  armShutdownDeadline,
  armShutdownGrace,
  deadline,
  exitStuck,
  STARTUP_DEADLINE_MS,
} from "./deadline.ts";
import { writeStopRecord } from "../service/daemonStop.ts";
import { VERSION } from "../service/platform.ts";
import { SERVE_EXIT_STOPPED } from "../service/windowsTask.ts";
import { lazyAcceptHandlers } from "./lazyAccept.ts";
import { languagesAvailable, lazyLanguageHandlers } from "./lazyLanguages.ts";
import { lazyReviewer } from "./lazyReviewer.ts";
import { lazyUsage } from "./lazyUsage.ts";
import { lazyVoiceHandlers } from "./lazyVoice.ts";
import { LiveNotifierLive } from "../push/liveNotifier.ts";
import { PushNotifierLive } from "../push/notifier.ts";
import { CommitIdentitiesLive } from "../shares/identities.ts";
import { ShareTargetsLive } from "../shares/targets.ts";
import { PairingBookLive } from "../extensions/book.ts";
import { PairingBook } from "../engine/queueAccess.ts";
import { scheduleHandlersLive } from "../schedules/index.ts";
import { SchedulesLive } from "../schedules/live.ts";
import { ScheduleAuthorityPolicy } from "../schedules/policy.ts";

/** Exit status when another Daemon already holds the lock or answers on the socket. */
export const SERVE_EXIT_ALREADY_RUNNING = 75;

/** Benchmarks script their Harness, so they skip Codex's rollout logs. */
const bench = process.env.POLARIS_BENCH_HARNESS === "1";

/**
 * The Usage index and the Plan Limit sink the drivers report to, loaded on
 * first use; `usage.watch` seeds Codex's last Plan Limits from its rollout logs.
 */
const usageSourceSettings = limitSourceSettings();

const benchLimitPath = process.env.POLARIS_BENCH_PLAN_LIMIT_PATH;

const usageServices = lazyUsage(
  bench ? {} : { planLimitSeed: latestRolloutLimits() },
  bench ? benchLimitSources(benchLimitPath) : usageSourceSettings
).pipe(Layer.provide(UsageSessions.layer));

function benchLimitSources(searchPath: string | undefined) {
  return searchPath ? { searchPath, ...usageSourceSettings } : undefined;
}

/** The relay sits under the Engine; the hosting it uses is built with the transport and bound below. */
const hostingSlot = browserHostingSlot();

/** The per-session CDP relay (ENG-616), over the Browser hosting the byte-stream handlers bind. */
const cdpRelay = Layer.suspend(() =>
  CdpRelay.layer({ home: paths().root, version: VERSION }).pipe(Layer.provide(hostingSlot.layer))
);

const browserMcp = BrowserMcp.layer.pipe(
  Layer.provide(Layer.mergeAll(cdpRelay, AgentBrowser.layer))
);

/** Computer use's `AppControl` and `polaris_desktop` ask the Engine: bound once it is up, loaded or not. */
const computerUseBindings = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Engine;

    yield* (yield* ComputerUseLoads).bindApprovals(engine.requestAppApproval);
    yield* (yield* DesktopMcp).bindRequests(engine.requestComputerUse);
  })
);

/** One Harness availability report for the whole Daemon. */
const availability = Availability.layer();

/** One preference for the whole Daemon: the Claude driver reads it, the Engine serves it. */
const suggestedReplyPreference = SuggestedReplyPreference.layer().pipe(Layer.provide(availability));

/** The drivers report Plan Limits through the reporter, in front of the Usage index's sink. */
const harnesses = HarnessRegistryLive.pipe(
  Layer.provide(
    Layer.mergeAll(
      PlanLimitReporter.layer,
      browserMcp,
      lazySimulator,
      lazyComputerUse,
      suggestedReplyPreference,
      // A Turn refused for its sign-in re-probes it (ENG-1153).
      availability
    )
  )
);

/**
 * The services behind the handlers: the event store and engine, git,
 * attachments, Harnesses, Usage, terminals (the engine asks which are open in
 * a Review Checkout), the Rules and the Reviewer (whose sessions' approvals the
 * engine asks its policy about), and giving memory back once work settles.
 */
export const dataServices = lazyData;

export const traceServices = lazyTraces.pipe(Layer.provide(ReviewerPolicyLive));

/**
 * The Engine, the Polaris fallback for Suggested Replies, loaded once they're on (ENG-886), and
 * Asides (ADR 0125), whose answers in progress the Engine's session streams read.
 */
const engine = Layer.merge(lazySuggestedReplies, Asides.layer()).pipe(
  Layer.provideMerge(Engine.layer.pipe(Layer.provide(WorkspaceStartTrust.layer))),
  Layer.provideMerge(AsideAnswering.layer)
);

export const engineServices = Layer.mergeAll(
  computerUseBindings.pipe(Layer.provideMerge(engine)),
  releaseWhenQuiet()
).pipe(
  Layer.provideMerge(HarnessModelLists.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      ConstellationHarness.layer,
      ConstellationLiveness.proxyLayer,
      lazyHostResources,
      harnesses,
      // Computer use (ENG-846), loaded on first use; one instance with the Harnesses'.
      lazyComputerUse,
      CheckpointsLive,
      WorktreeTrackerLive,
      ReviewCheckoutGitLive,
      AttachmentStoreLive(),
      TerminalsDaemonLive,
      ReviewerPolicyLive,
      RulesLive,
      availability,
      suggestedReplyPreference
    )
  ),
  Layer.provideMerge(usageServices),
  Layer.provideMerge(dataServices),
  // RequestSends and Origin Approvals: the Requests RPCs and MCP's send_request share them.
  Layer.provideMerge(lazyRequests),
  Layer.provideMerge(traceServices),
  Layer.provideMerge(ReviewerSessions.layer),
  // The live Developer Mode: what `selfTraceExport`, Traces and Data see (ENG-709).
  Layer.provideMerge(DeveloperModeLive),
  Layer.provideMerge(DesktopInspection.layer),
  Layer.provideMerge(ClientSettings.layer),
  // The Simulator's hub and MCP server (ENG-829), loaded on first use; one instance with the Harnesses'.
  Layer.provideMerge(lazySimulator),
  // Co-author trailers read Teammates' commit emails from the Shares (ENG-941).
  Layer.provideMerge(CommitIdentitiesLive),
  // A queued Turn's Extension is checked against the Pairings as it would start (ENG-941).
  Layer.provideMerge(PairingBook.layer),
  Layer.provideMerge(liveSharedMemoryEligibility),
  Layer.provideMerge(lazySharedMemory),
  Layer.provideMerge(EventStore.layerLive)
);

/** One set of search indexes and tree watches, shared by files.*, requests.watch and exposure.watch. */
const fileSearch = FileSearchLive();

/**
 * Origins follows checkpoints and loads on first use; its RPCs and the MCP `origins` tool share it.
 * Exposure and Vulnerabilities each serve their RPCs and their MCP tools from one service.
 */
const daemonServices = Layer.mergeAll(
  lazyReviewer,
  Origins.layer,
  lazyVulnerabilities,
  lazyExposure.pipe(Layer.provide(fileSearch)),
  // Schedules (ADR 0145): the RPCs and the MCP tools share the one scheduler and its timer.
  SchedulesLive.pipe(Layer.provide(ScheduleAuthorityPolicy.layer))
).pipe(Layer.provideMerge(engineServices));

/** Host-address and Browser streams (ENG-613); `HostPresence` comes from the transport. */
const byteStreamHandlers = Layer.merge(ByteStreamRpcsLive, hostingSlot.bind).pipe(
  Layer.provide(
    Layer.mergeAll(HostAddressStreams.layer, BrowserHosting.layerLive()).pipe(
      Layer.provideMerge(ByteStreamQuota.layer())
    )
  )
);

/** Every real handler layer the Daemon mounts. Compose new modules' layers here. */
export const daemonHandlers = Layer.mergeAll(
  lazyDataHandlers,
  lazyTraceHandlers,
  lazyRequestHandlers.pipe(Layer.provide(fileSearch)),
  lazyExposureHandlers,
  lazyPreviewHandlers,
  PredictionCapabilityLive,
  PredictionServerLive,
  lazyLanguageHandlers,
  InlineRpcsLive,
  AsideRpcHandlers,
  PredictionRpcsLive,
  CommitMessageRpcsLive,
  EngineRpcHandlers,
  SessionStartRpcHandlers,
  VisualsRpcHandlers,
  SettingsRpcHandlers,
  TelemetryRpcHandlers.pipe(Layer.provide(DaemonTelemetryLive)),
  SharedMemoryRpcHandlers,
  DeveloperModeRpcHandlers,
  InspectionRpcHandlers,
  ClientSettingsRpcHandlers,
  lazyComputerUseHandlers,
  RestartRpcHandlers,
  DiagnosticsRpcHandlers,
  ContinuityRpcsLive.pipe(Layer.provide(Continuity.layer)),
  HostStatsRpcsLive.pipe(Layer.provide(HostStats.layer())),
  TracingSkillRpcsLive,
  PushNotifierLive,
  LiveNotifierLive,
  ResourceRpcsLive,
  lazyConstellationHandlers,
  FilesRpcsLive.pipe(Layer.provide(fileSearch)),
  GitRpcsLive,
  OriginRpcsLive,
  lazyVulnerabilityHandlers,
  // Words read in code first, then one small model (schedules/timeReader).
  scheduleHandlersLive,
  AttachmentRpcsLive,
  HarnessRpcsLive,
  AvailabilityRpcsLive,
  RemoteAgentServing,
  UsageRpcsLive,
  ReviewReadRpcsLive,
  lazyAcceptHandlers,
  ReviewerRpcsLive,
  TerminalRpcsLive.pipe(Layer.provide(TerminalsDaemonLive)),
  lazyVoiceHandlers,
  byteStreamHandlers,
  SimulatorRpcHandlers,
  selfTraceExport,
  ShareTargetsLive,
  PairingBookLive
).pipe(Layer.provideMerge(daemonServices));

/** What the lazy language handlers serve: unavailable where no language artifact runs. */
export const LANGUAGE_CAPABILITIES: ReadonlyArray<Capability> = [
  "prediction.context",
  "languages",
  "languages.trust",
  "languages.format",
  "languages.project-format",
  "languages.buffer-acknowledgments",
  "languages.edit-preparation",
  "languages.edits",
  "languages.resources",
  "languages.resources.tree-v2",
];

export const daemonCapabilities: ReadonlyArray<Capability> = [
  "prediction.capability",
  ...(languagesAvailable() ? LANGUAGE_CAPABILITIES : []),
  "inline.propose",
  "prediction.complete",
  "prediction.edit",
  "prediction.server",
  "prediction.managed",
  "commit.suggest-message",
  "approval.secret",
  "developer-mode",
  "developer-mode.inspection",
  PRODUCT_TELEMETRY_CAPABILITY,
  "data",
  "data.writes",
  "data.revoke-withdraws",
  "data.schemaDiff",
  "data.schemaDiff.turns",
  "data.sqlite",
  "traces",
  "traces.settings",
  "traces.compare",
  "traces.skill",
  "traces.profiles",
  "traces.profiles.attach",
  "traces.self",
  "requests",
  "exposure",
  ...(livePreview() ? [PREVIEW_CAPABILITY] : []),
  "constellation",
  "constellation.defaults",
  "constellation.logbook",
  "constellation.loops",
  "constellation.loop-tighten",
  "constellation.logbook-navigator",
  "constellation.retarget",
  "extensions",
  "remote-access",
  "host.restart",
  "host.diagnostics",
  "linked-devices",
  "web-app-access",
  "remote-agents",
  "linked-devices.presence",
  "linked-devices.relay-url",
  "linked-devices.fork",
  "linked-devices.stop-subagent",
  "shares",
  "shares.contributor",
  "shares.session-attention",
  "shares.set-role",
  "presence",
  "client-settings",
  SHARED_MEMORY_CAPABILITY,
  "voice",
  "schedules",
  ...HARNESS_CATALOGUE.map((harness) => harness.capability),
  "harness.availability",
  "harness.models",
  "harness.commands",
  "harness.spinner-verbs",
  "session.set-model",
  "session.service-tier",
  "session.steer",
  "session.steer-attachments",
  "session.recall-steer",
  "session.fork",
  "session.daybreak",
  "session.daybreak-choices",
  "session.terminal-handoff",
  "session.terminal-command",
  "workspace.setup",
  "workspace.order",
  "session.live-items",
  "session.subagents",
  "session.polaris-subagents",
  "session.child-stop",
  "session.background-tasks",
  "session.turn-paging",
  "session.stop-background",
  "session.file-patches",
  "session.background-command",
  "session.comments",
  "session.queued-turns",
  "session.background-command-failed",
  "session.stop-subagent",
  "session.interrupt-requested",
  "session.compaction",
  "session.notify",
  "session.grants",
  "session.start",
  "session.pin",
  "session.unseen",
  "session.review-subject",
  "session.background-reports",
  "session.checkpoint-commit",
  "session.limited",
  "session.plan-mode",
  "session.user-turns",
  "session.shell-command",
  "session.continuity",
  "files.read",
  "files.archive",
  "files.versioned",
  "files.write",
  "files.manage",
  "files.watch-file",
  ...(supportsTrash ? ["files.trash" as const] : []),
  "files.search",
  "files.watch",
  "git.diff",
  "git.diff-files",
  "git.diff-turns",
  "git.show",
  "git.write",
  "git.init",
  "git.watch",
  "git.sync",
  "git.log",
  "origins",
  "vulnerabilities",
  "vulnerabilities.books",
  "session.feedback",
  "session.accept",
  "review.checkouts",
  "review.risk-summary",
  "review.ask",
  "review.verdicts",
  "review.reviewer-settings",
  "review.walkthrough",
  "review.latest-summary",
  "review.turn-summary",
  "session.accept-latest",
  "attachments.stage",
  "attachments.read",
  "attachments.settings",
  "sessions.auto-archive",
  "sessions.idle-compaction",
  "sessions.suggested-replies",
  "session.asides",
  "sessions.visuals",
  "terminal",
  "terminal.binary",
  "terminal.completion",
  "usage",
  "usage.plan-limit-sources",
  "usage.plan-limit-removals",
  "usage.plan-limit-window-removals",
  "usage.plan-evidence",
  PLAN_LIMIT_TOOLS_CAPABILITY,
  "host.resources",
  "host.stats",
  "host-address",
  "host-address.names",
  "browser.host",
  "computer-use",
  ...(simulatorCapable(hostPlatform()) ? ["simulator" as const] : []),
];

/**
 * Resolves with the reason when this Daemon is asked to stop on its Windows
 * control pipe (`service/windowsControl.ts`); elsewhere a stop is a signal, so never.
 */
const stopRequests = Effect.gen(function* () {
  const stop = yield* Deferred.make<string>();

  if (process.platform !== "win32") return Deferred.await(stop);
  const { serveControl } = yield* Effect.promise(() => import("../service/windowsControl.ts"));

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      serveControl(paths().root, VERSION, (reason) => {
        Deferred.doneUnsafe(stop, Effect.succeed(reason));
      })
    ),
    (control) => Effect.sync(() => control.stop())
  );

  return Deferred.await(stop);
});

export const serveProgram = Effect.scoped(
  Effect.gen(function* () {
    const startup = yield* Effect.acquireRelease(
      Effect.sync(() =>
        deadline("taking the upgrade hand-off", {
          ms: STARTUP_DEADLINE_MS,
          onExpire: exitStuck("startup"),
        })
      ),
      (armed) => Effect.sync(armed.clear)
    );

    yield* takeHandoff();

    // Adopt descriptors before the login-shell PATH probe or any handler starts a child.
    startup.phase("probing the login shell's PATH");

    if (!bench) process.env.PATH = userPath({ env: process.env });

    const listening = yield* Deferred.make<void>();

    const server = yield* startServer({
      handlers: daemonHandlers.pipe(
        Layer.provide(Layer.succeed(DaemonListening)(Deferred.await(listening)))
      ),
      authorizeActor: authorizeSessionActor,
      capabilities: daemonCapabilities,
      gateway: { port: yield* configuredGatewayPort(paths().config) },
      // Windows has no execve or SIGUSR2: an upgrade there stops and restarts the Daemon (ADR 0060).
      upgrades: process.platform !== "win32",
      onPhase: startup.phase,
    });

    startup.clear();

    // Return temporary startup allocations once every handler and listener is installed.
    yield* releaseMemory;

    reportStartupModules();

    yield* Effect.logInfo(`polaris Daemon listening on ${server.socketPath}`);
    yield* Deferred.succeed(listening, undefined);

    if (server.gateway !== null)
      yield* Effect.logInfo(`the gateway listens on ${server.gateway.url}`);

    const reason = yield* yield* stopRequests;
    yield* Effect.sync(() => {
      armShutdownDeadline();

      if (reason !== "uninstall") writeStopRecord(paths().root, reason, VERSION);
    });
    yield* Effect.logInfo(`polaris Daemon stopping on request (${reason})`);
  })
).pipe(
  // Every Daemon Span goes through the Self-Trace Tracer, which is native while it is off.
  Effect.withTracer(selfTracer),
  // Dated lines in a log that rolls over (ENG-1151); warnings and errors also land on Self-Traces.
  Effect.provideServiceEffect(
    Logger.CurrentLoggers,
    Effect.sync(
      (): ReadonlySet<Logger.Logger<unknown, unknown>> =>
        new Set([
          daemonLogger(outputRotation({ dir: paths().logs })),
          redactedLogger(selfTraceLogger(selfTracer.logs)),
        ])
    )
  ),
  // A requested stop ends the scope gracefully; then nothing may keep the process alive.
  Effect.andThen(() => Effect.sync(() => process.exit(SERVE_EXIT_STOPPED))),
  Effect.catchTag("DaemonAlreadyRunning", (error) =>
    Effect.sync(() => {
      process.stderr.write(`polaris serve: ${error.message}\n`);
      process.exit(SERVE_EXIT_ALREADY_RUNNING);
    })
  )
);

export const runServe = (program = serveProgram) => {
  installDebugHooks();
  armShutdownGrace();
  BunRuntime.runMain(program);
};

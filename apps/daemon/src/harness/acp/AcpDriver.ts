/**
 * The generic ACP Harness driver: drives the user's own, unmodified Harness
 * binary as an Agent Client Protocol agent on stdio. A Harness can share a
 * process across sessions or use one per session. Sign-in stays in the Harness.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  HARNESS_CATALOGUE,
  harnessEntry,
  type HarnessStatus,
  type PermissionMode,
} from "@polaris/protocol";
import { Deferred, type Duration, Effect, RcRef, type Scope, Semaphore } from "effect";
import { polarisHome } from "../../paths.ts";
import { probeHarness } from "../availability/probe.ts";
import { HarnessError, type HarnessDriver, type HarnessProbe } from "../HarnessDriver.ts";
import { AcpCommands } from "./commands.ts";
import {
  type AcpOpenOptions,
  newSession,
  openSession,
  type SessionSettings,
} from "./AcpSession.ts";
import type { ToolServers } from "../toolServers.ts";
import { type AgentConnection, spawnAgent } from "./AgentConnection.ts";
import { bridgeFiles } from "./bridgeFiles.ts";
import type { AcpHarness } from "./harnesses.ts";
import type { PlanLimitReporter } from "../limits/PlanLimitReporter.ts";
import { toModels } from "./models.ts";
import { museLimitReader } from "./museLimits.ts";
import { guardMuseWorkspace } from "./museMcp.ts";
import type * as P from "./protocol.ts";

export type { AcpOpenOptions } from "./AcpSession.ts";

export interface AcpDriverOptions extends ToolServers {
  readonly harness: AcpHarness;
  readonly planLimits?: PlanLimitReporter["Service"];
  /** The Harness binary, looked up each time the agent starts (it may be installed later). */
  readonly binaryPath: () => string | null;
  /** Reported to the agent as `clientInfo.version`. */
  readonly clientVersion?: string;
  /** Where Model listing opens its throwaway session; defaults to `~/.polaris/acp/<kind>`. */
  readonly listCwd?: string;
  /** Where sessions' bridge files go; defaults to `~/.polaris/mcp-bridge/<kind>`. */
  readonly bridgeDir?: string;
  /** How long a capped legacy mode waits for confirmation after `session/set_mode`; injectable for tests. */
  readonly legacyModeTimeout?: Duration.Input | undefined;
}

interface Agent {
  readonly conn: AgentConnection;
  readonly path: string;
}

/** The statuses a Harness can't run with on this Host at all. */
const UNAVAILABLE: ReadonlySet<HarnessStatus> = new Set([
  "not-installed",
  "unsupported",
  "outdated",
]);

/** Everything the availability probe says, as a driver probe: `--version`, never a session. */
const probeAcp = (harness: AcpHarness): Effect.Effect<HarnessProbe> => {
  const entry = HARNESS_CATALOGUE.find((known) => known.kind === harness.kind);

  if (entry === undefined)
    return Effect.succeed({
      available: false,
      version: null,
      detail: `${harness.kind} is not in the catalogue`,
    });

  return probeHarness(entry, process.env).pipe(
    Effect.map((report) => ({
      available: !UNAVAILABLE.has(report.status),
      version: report.version,
      detail: report.detail,
    }))
  );
};

export const makeAcpDriver = (
  options: AcpDriverOptions
): Effect.Effect<HarnessDriver, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { harness } = options;

    const limits =
      harness.kind === "muse" && options.planLimits !== undefined
        ? museLimitReader(options.planLimits, yield* Effect.scope)
        : undefined;

    const name = harnessEntry(harness.kind)?.name ?? harness.kind;
    const fail = (message: string) => new HarnessError({ harness: harness.kind, message });

    const startAgent = (
      extraArgs: ReadonlyArray<string> = [],
      onSpawn?: (stop: Effect.Effect<void>) => Effect.Effect<void>,
      mcpServers: ReadonlyArray<P.McpServerStdio> = []
    ) =>
      Effect.gen(function* () {
        const path = options.binaryPath();

        if (path === null)
          return yield* fail(`${harness.binary} was not found on PATH; install ${name} to use it`);

        const mcp = harness.mcpLaunch?.(mcpServers);

        const conn = yield* spawnAgent({
          harness: harness.kind,
          argv: [path, ...harness.acpArgs, ...extraArgs, ...(mcp?.args ?? [])],
          env: mcp?.env,
          clientVersion: options.clientVersion ?? "0.0.0",
          dedicated: harness.processPerSession === true,
          onSpawn,
        });

        return { conn, path } satisfies Agent;
      });

    // Set right after `RcRef.make`; the agent's watcher only runs once one has started.
    let invalidate: Effect.Effect<void> = Effect.void;

    const agent = yield* RcRef.make({
      acquire: Effect.gen(function* () {
        const started = yield* startAgent();

        // A crashed agent is replaced by the next session, not handed out again.
        yield* Deferred.await(started.conn.closed).pipe(
          Effect.andThen(invalidate),
          Effect.forkScoped
        );

        running = started.conn;

        return started;
      }),
    });

    invalidate = RcRef.invalidate(agent);
    /** The sessions open on the agent process, and the process they are on. */
    let open = 0;
    let running: AgentConnection | null = null;
    const admission = yield* Semaphore.make(1);

    const stopConnection = (
      conn: AgentConnection,
      begin: Effect.Effect<boolean>,
      exclusive: boolean
    ) => {
      const stop = Effect.gen(function* () {
        if (!(yield* begin)) return false;
        yield* conn.stop;

        return yield* conn.awaitExit.pipe(Effect.timeout("5 seconds"), Effect.isSuccess);
      });

      return harness.processPerSession
        ? stop
        : admission.withPermits(1)(
            Effect.suspend(() =>
              running === conn && (!exclusive || open === 1)
                ? stop.pipe(Effect.tap((stopped) => (stopped ? invalidate : Effect.void)))
                : Effect.succeed(false)
            )
          );
    };

    const sharedLease = admission.withPermits(1)(
      RcRef.get(agent).pipe(
        Effect.tap(() =>
          Effect.acquireRelease(
            Effect.sync(() => void (open += 1)),
            () => Effect.sync(() => void (open -= 1))
          )
        )
      )
    );

    const acquireAgent = (
      settings: SessionSettings,
      mcpServers: ReadonlyArray<P.McpServerStdio>,
      onSpawn: (stop: Effect.Effect<void>) => Effect.Effect<void>
    ) =>
      harness.processPerSession
        ? Effect.suspend(() => startAgent(harness.sessionArgs?.(settings), onSpawn, mcpServers))
        : sharedLease;

    const commands = new AcpCommands();

    const bridge = bridgeFiles(
      options.bridgeDir ?? join(polarisHome(), "mcp-bridge", harness.kind)
    );

    const toolServers: ToolServers = {
      browser: options.browser,
      simulator: options.simulator,
      desktop: options.desktop,
    };

    const listModels = Effect.scoped(
      Effect.gen(function* () {
        const cwd = options.listCwd ?? join(polarisHome(), "acp", harness.kind);
        mkdirSync(cwd, { recursive: true });

        if (harness.kind === "muse") yield* guardMuseWorkspace(cwd);
        const { conn } = yield* harness.processPerSession ? startAgent() : sharedLease;
        const session = yield* newSession(conn, harness, { cwd, mcpServers: [] });

        yield* conn.closeSession(session.sessionId);

        return toModels(session.configOptions ?? [], harness.modelOptionId);
      })
    );

    const capabilities: HarnessDriver["capabilities"] = {
      steer: false,
      liveCoAttach: false,
      switchModel: true,
      constellations: harness.constellations ?? true,
      constellationWorker: harness.constellationWorker ?? false,
      refusedModes: harness.refusedModes ?? {},
      modeOnArgv: harness.processPerSession === true && harness.modeOnArgv === true,
    };

    const refusedMode = (mode: PermissionMode) => {
      const reason = capabilities.refusedModes?.[mode];

      return reason === undefined ? Effect.void : Effect.fail(fail(reason));
    };

    return {
      kind: harness.kind,
      capabilities,
      probe: probeAcp(harness),
      listModels,
      listCommands: (cwd) => Effect.sync(() => commands.list(cwd)),
      validatePermissionMode: (requested) => refusedMode(requested.permissionMode),
      open: (openOptions: AcpOpenOptions) =>
        Effect.gen(function* () {
          // An ACP agent reads files with its own tools, which Polaris can't hold to a checkout.
          if (openOptions.readOnly === true)
            return yield* fail(
              `${name} can't keep the reviewer to its checkout. Choose Claude Code or Codex as the reviewer.`
            );
          yield* refusedMode(openOptions.permissionMode);

          return yield* openSession(
            {
              harness,
              acquireAgent,
              stopConnection,
              commands,
              bridge,
              toolServers,
              limits,
              legacyModeTimeout: options.legacyModeTimeout,
            },
            openOptions
          );
        }),
    } satisfies HarnessDriver;
  });

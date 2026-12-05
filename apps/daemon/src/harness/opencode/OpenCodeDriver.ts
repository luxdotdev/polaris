/**
 * The OpenCode Harness driver: drives the user's own `opencode` (2.4.3 or newer)
 * through the `/api` HTTP + SSE API of one `opencode serve` per Host (ENG-199 Q10, ADR 0118). Polaris never
 * reads, stores or forwards OpenCode's provider credentials (ADR 0001); sign-in
 * stays in OpenCode's own `opencode auth login` or its TUI's `/connect`.
 */
import { harnessEnv } from "../environment.ts";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, type Scope } from "effect";
import { polarisHome } from "../../paths.ts";
import type { HarnessDriver, HarnessProbe } from "../HarnessDriver.ts";
import type { PlanLimitReporter } from "../limits/PlanLimitReporter.ts";
import type { ToolServers } from "../toolServers.ts";
import { clientFor, inLocation } from "./Client.ts";
import { toModels } from "./mapping.ts";
import { readModels } from "./models.ts";
import { openSession } from "./OpenCodeSession.ts";
import { listOpenCodeCommands } from "./commands.ts";
import * as P from "./protocol.ts";
import { acquireServer, type OpenCodeServer, type ServerOptions } from "./Server.ts";

export interface OpenCodeDriverOptions extends ServerOptions, ToolServers {
  /** Where OpenCode's allowance is reported; absent in tests and the bench. */
  readonly planLimits?: PlanLimitReporter["Service"];
  /** An empty directory the server lists Models from; defaults to `~/.polaris/opencode`. */
  readonly modelsDirectory?: string;
  /** Tests only: a server to use instead of starting `opencode serve`. */
  readonly server?: OpenCodeServer;
}

/** Throwaway XDG directories, so `opencode --version` writes nothing under the user's home. */
export const scratchXdg = (root: string) => ({
  XDG_DATA_HOME: join(root, "data"),
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_STATE_HOME: join(root, "state"),
  XDG_CACHE_HOME: join(root, "cache"),
});

/** `opencode --version` only, with throwaway XDG directories: never a server, a session or a login. */
export const probeOpenCode = (opencodePath: string | null): Effect.Effect<HarnessProbe> =>
  Effect.promise(async (): Promise<HarnessProbe> => {
    if (opencodePath === null)
      return { available: false, version: null, detail: "opencode was not found on PATH" };
    const scratch = mkdtempSync(join(tmpdir(), "polaris-opencode-probe-"));

    try {
      const proc = Bun.spawn([opencodePath, "--version"], {
        env: harnessEnv({ ...process.env, ...scratchXdg(scratch) }),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 5_000,
      });

      const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);

      if (code !== 0)
        return { available: false, version: null, detail: (err || out).trim() || `exit ${code}` };

      return {
        available: true,
        version: out.trim().match(/(\d+\.\d+\.\d+\S*)/)?.[1] ?? null,
        detail: opencodePath,
      };
    } catch (cause) {
      return { available: false, version: null, detail: String(cause) };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

const decodeProviders = P.dataDecoder(P.Providers);

const decodeDefault = P.dataDecoder(P.ModelInfo);

/**
 * Builds the driver. The server it starts lives at most as long as the caller's
 * scope (normally the HarnessRegistry layer), and stops once no session holds it.
 */
export const makeOpenCodeDriver = (
  options: OpenCodeDriverOptions
): Effect.Effect<HarnessDriver, never, Scope.Scope> =>
  Effect.gen(function* () {
    const server = options.server ?? (yield* acquireServer(options));
    const modelsDirectory = options.modelsDirectory ?? join(polarisHome(), "opencode");

    const listModels = Effect.scoped(
      Effect.gen(function* () {
        mkdirSync(modelsDirectory, { recursive: true });
        const client = clientFor(yield* server.lease);
        const at = (path: string) => client.get(inLocation(path, modelsDirectory));
        const models = yield* readModels(client, modelsDirectory);
        const providers = decodeProviders(yield* at("/api/provider"));
        const preferred = decodeDefault(yield* at("/api/model/default"));

        return toModels(models, providers ?? [], preferred);
      })
    );

    const listCommands = (cwd: string) =>
      Effect.scoped(
        Effect.gen(function* () {
          return yield* listOpenCodeCommands(clientFor(yield* server.lease), cwd);
        })
      );

    return {
      kind: "opencode",
      capabilities: {
        steer: true,
        steerAttachments: true,
        recallSteer: true,
        liveCoAttach: true,
        switchModel: true,
        compact: true,
        constellations: true,
      },
      probe: Effect.suspend(() => probeOpenCode(options.opencodePath())),
      listModels,
      listCommands,
      restartServer: server.restart,
      open: (openOptions) =>
        openSession(
          {
            server,
            planLimits: options.planLimits,
            browser: options.browser,
            simulator: options.simulator,
            desktop: options.desktop,
          },
          openOptions
        ),
    } satisfies HarnessDriver;
  });

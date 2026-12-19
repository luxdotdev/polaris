/**
 * The MCP servers Polaris adds to an ACP session beside a Constellation's, under the names
 * Claude Code and Codex use: the Browser's (`polaris_browser`, a lazy Browser gateway),
 * the Simulator's and computer use (`polaris_desktop`), both through the stdio bridge, or all
 * behind one gateway entry (`mcpServers.ts`).
 */
import { Effect, type Scope } from "effect";
import { SIMULATOR_MCP_NAME } from "../../simulator/service.ts";
import { BROWSER_MCP_NAME } from "../browser/index.ts";
import { DESKTOP_MCP_NAME } from "../desktop/metadata.ts";
import type { OpenOptions } from "../HarnessDriver.ts";
import type { ToolServers } from "../toolServers.ts";
import type { BackendSpec } from "../../cli/mcpGateway/file.ts";
import type { BridgeFiles } from "./bridgeFiles.ts";
import type * as P from "./protocol.ts";

type Entries = Effect.Effect<ReadonlyArray<P.McpServerStdio>, never, Scope.Scope>;

type Backends = Effect.Effect<ReadonlyArray<BackendSpec>, never, Scope.Scope>;

/** A server whose bridge file can't be written is left out: the session opens without it. */
const bridged = (bridge: BridgeFiles, options: OpenOptions, name: string, url: string): Entries =>
  bridge.hold(options.sessionId, name, url).pipe(
    Effect.map((entry) => [entry]),
    Effect.catchCause((cause) =>
      Effect.as(Effect.logWarning(`session ${options.sessionId}: no ${name} tools`, cause), [])
    )
  );

/** Its env names the session's config file, which holds the relay URL: nothing here is secret. */
const browserBackend = (browser: ToolServers["browser"], options: OpenOptions): Backends =>
  Effect.gen(function* () {
    const server = browser === undefined ? null : yield* browser.forSession(options.sessionId);

    if (server === null) return [];

    return [
      { name: BROWSER_MCP_NAME, command: server.command, args: [...server.args], env: server.env },
    ];
  });

const simulatorBackend = (simulator: ToolServers["simulator"], options: OpenOptions): Backends =>
  Effect.gen(function* () {
    const server = simulator === undefined ? null : yield* simulator.forSession(options.sessionId);

    return server === null ? [] : [{ name: SIMULATOR_MCP_NAME, url: server.url }];
  });

const desktopBackend = (desktop: ToolServers["desktop"], options: OpenOptions): Backends =>
  Effect.gen(function* () {
    const server = desktop === undefined ? null : yield* desktop.forSession(options);

    return server === null ? [] : [{ name: DESKTOP_MCP_NAME, url: yield* server.url }];
  });

/** The servers besides a Constellation's; none for a read-only session, and none the Host can't run. */
export const acpToolBackends = (servers: ToolServers, options: OpenOptions): Backends =>
  Effect.gen(function* () {
    if (options.readOnly === true) return [];

    return [
      ...(yield* browserBackend(servers.browser, options)),
      ...(yield* simulatorBackend(servers.simulator, options)),
      ...(yield* desktopBackend(servers.desktop, options)),
    ];
  });

/** The Browser has its own lazy gateway beside the loopback bridges. */
export const acpToolServers = (
  bridge: BridgeFiles,
  options: OpenOptions,
  backends: ReadonlyArray<BackendSpec>
): Entries =>
  Effect.forEach(backends, (backend): Entries =>
    "url" in backend
      ? bridged(bridge, options, backend.name, backend.url)
      : bridge.holdGateway(options.sessionId, [backend], BROWSER_MCP_NAME).pipe(
          Effect.map((entry) => [entry]),
          Effect.catchCause((cause) =>
            Effect.as(
              Effect.logWarning(`session ${options.sessionId}: no Browser tools`, cause),
              []
            )
          )
        )
  ).pipe(Effect.map((entries) => entries.flat()));

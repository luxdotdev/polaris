/**
 * The MCP servers Polaris adds to an ACP session beside a Constellation's, under the names
 * Claude Code and Codex use: the Browser's (`polaris_browser`, agent-browser's own stdio server),
 * the Simulator's and computer use (`polaris_desktop`), both through the stdio bridge.
 */
import { Effect, type Scope } from "effect";
import { SIMULATOR_MCP_NAME } from "../../simulator/service.ts";
import { BROWSER_MCP_NAME } from "../browser/index.ts";
import { DESKTOP_MCP_NAME } from "../desktop/metadata.ts";
import type { OpenOptions } from "../HarnessDriver.ts";
import type { ToolServers } from "../toolServers.ts";
import type { BridgeFiles } from "./bridgeFiles.ts";
import type * as P from "./protocol.ts";

type Entries = Effect.Effect<ReadonlyArray<P.McpServerStdio>, never, Scope.Scope>;

/** A server whose bridge file can't be written is left out: the session opens without it. */
const bridged = (bridge: BridgeFiles, options: OpenOptions, name: string, url: string): Entries =>
  bridge.hold(options.sessionId, name, url).pipe(
    Effect.map((entry) => [entry]),
    Effect.catchCause((cause) =>
      Effect.as(Effect.logWarning(`session ${options.sessionId}: no ${name} tools`, cause), [])
    )
  );

/** Its env names the session's config file, which holds the relay URL: nothing here is secret. */
const browserEntry = (browser: ToolServers["browser"], options: OpenOptions): Entries =>
  Effect.gen(function* () {
    const server = browser === undefined ? null : yield* browser.forSession(options.sessionId);

    if (server === null) return [];

    return [
      {
        name: BROWSER_MCP_NAME,
        command: server.command,
        args: [...server.args],
        env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
      },
    ];
  });

const simulatorEntry = (
  simulator: ToolServers["simulator"],
  bridge: BridgeFiles,
  options: OpenOptions
): Entries =>
  Effect.gen(function* () {
    const server = simulator === undefined ? null : yield* simulator.forSession(options.sessionId);

    return server === null ? [] : yield* bridged(bridge, options, SIMULATOR_MCP_NAME, server.url);
  });

const desktopEntry = (
  desktop: ToolServers["desktop"],
  bridge: BridgeFiles,
  options: OpenOptions
): Entries =>
  Effect.gen(function* () {
    const server = desktop === undefined ? null : yield* desktop.forSession(options);

    return server === null
      ? []
      : yield* bridged(bridge, options, DESKTOP_MCP_NAME, yield* server.url);
  });

/** None for a read-only session; each service already leaves out what the Host can't run. */
export const acpToolServers = (
  servers: ToolServers,
  bridge: BridgeFiles,
  options: OpenOptions
): Entries =>
  Effect.gen(function* () {
    if (options.readOnly === true) return [];

    return [
      ...(yield* browserEntry(servers.browser, options)),
      ...(yield* simulatorEntry(servers.simulator, bridge, options)),
      ...(yield* desktopEntry(servers.desktop, bridge, options)),
    ];
  });

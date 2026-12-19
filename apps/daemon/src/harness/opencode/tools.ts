/**
 * The Daemon's tools in an OpenCode session: its Constellation attachments, the Browser, the
 * Simulator and computer use, each an MCP server the Daemon hosts over its own WebSocket
 * (`clientMcp.ts`). No token reaches OpenCode: not on argv, in its environment or in a URL.
 *
 * A hosted server is seen by every session in its directory, so each is named for its
 * session and the session's ruleset hides every other one. See the README, "Daemon tools".
 */
import type { PermissionMode } from "@polaris/protocol";
import { Effect, type Scope } from "effect";
import { sessionAttachments } from "../../constellation/skills/preamble.ts";
import { BROWSER_MCP_NAME } from "../browser/index.ts";
import { DESKTOP_MCP_NAME } from "../desktop/index.ts";
import type { OpenOptions } from "../HarnessDriver.ts";
import { SIMULATOR_MCP_NAME } from "../../simulator/service.ts";
import type { ToolServers } from "../toolServers.ts";
import type { OpenCodeClient } from "./Client.ts";
import {
  type Allowed,
  type EndpointFor,
  hostEndpoint,
  browserEndpoint,
  toolEndpoint,
} from "./clientMcp.ts";
import { rule } from "./mapping.ts";
import type * as P from "./protocol.ts";

/** Every server the Daemon hosts is named `polaris…`: one rule hides them all. */
const HIDE_ALL = rule("polaris_*", "deny");

/** The part of a server's name that is its session's: the Polaris session id's first 12 hex digits. */
export const suffixOf = (sessionId: string) =>
  sessionId
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/g, "")
    .slice(0, 12);

/** `polaris` for the session whose id starts `1f0c…` is `polaris_1f0c…`. */
export const serverName = (base: string, sessionId: string) => `${base}_${suffixOf(sessionId)}`;

export interface SessionTools {
  readonly browserAction: string | null;
  /** Appended to a mode's ruleset: other sessions' servers hidden, this session's opened. */
  readonly rules: (mode: PermissionMode) => P.PermissionRuleset;
  /** How this session's servers are named, for the model; null when it has none. */
  readonly instructions: string | null;
}

interface Hosted {
  readonly base: string;
  /** Asked about as the mode says (the Browser, the Simulator), or always allowed. */
  readonly asks: boolean;
  readonly endpoint: EndpointFor;
  readonly instructions?: string | undefined;
}

/** A mode that asks before a tool runs asks before the Browser and the Simulator too. */
const effectFor = (mode: PermissionMode, asks: boolean) =>
  asks && mode !== "auto" && mode !== "full-access" ? "ask" : "allow";

const namesNote = (sessionId: string, bases: ReadonlyArray<string>) =>
  [
    `In this session each of Polaris's MCP servers has the suffix _${suffixOf(sessionId)}: ${bases
      .map((base) => `${base} is ${serverName(base, sessionId)}`)
      .join(", ")}.`,
    `Where these instructions name a tool as mcp__<server>__<tool>, call <tool> on that server.`,
  ].join(" ");

/** The servers a session gets, in the order their names are handed out. */
const serversFor = Effect.fnUntraced(function* (
  servers: ToolServers,
  options: OpenOptions,
  allowed: Allowed
) {
  const hosted: Array<Hosted> = sessionAttachments(options).map((attachment, index) => ({
    base: index === 0 ? "polaris" : `polaris_${index}`,
    asks: false,
    endpoint: toolEndpoint(
      {
        name: "polaris",
        tools: async () => (await attachment.listTools?.()) ?? attachment.tools,
      },
      allowed
    ),
  }));

  const browser = yield* servers.browser?.forSession(options.sessionId) ?? Effect.succeed(null);

  if (browser !== null)
    hosted.push({
      base: BROWSER_MCP_NAME,
      asks: true,
      endpoint: browserEndpoint(browser, allowed),
    });

  const simulator = yield* servers.simulator?.forSession(options.sessionId) ?? Effect.succeed(null);

  if (simulator !== null)
    hosted.push({
      base: SIMULATOR_MCP_NAME,
      asks: true,
      endpoint: toolEndpoint(
        {
          name: SIMULATOR_MCP_NAME,
          tools: () =>
            Promise.resolve(
              simulator.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
                annotations: tool.annotations,
                call: (input) => simulator.call(tool.name, input),
              }))
            ),
        },
        allowed
      ),
    });

  const desktop = yield* (
    servers.desktop?.forSession({ sessionId: options.sessionId }) ?? Effect.succeed(null)
  );

  // Allowed outright: Polaris's own approvals gate each app (ADR 0107).
  if (desktop !== null)
    hosted.push({
      base: DESKTOP_MCP_NAME,
      asks: false,
      instructions: desktop.instructions,
      endpoint: toolEndpoint(
        {
          name: DESKTOP_MCP_NAME,
          instructions: desktop.instructions,
          tools: () => Promise.resolve(desktop.tools),
        },
        allowed
      ),
    });

  return hosted;
});

/**
 * Hosts the session's servers for the scope. `callers` lists the OpenCode sessions that may
 * call them (the session's own and its Subagents'); a server whose socket fails is left out.
 */
export const sessionTools = (
  deps: {
    readonly client: OpenCodeClient;
    readonly cwd: string;
    readonly servers: ToolServers;
    readonly callers: () => ReadonlyArray<string>;
  },
  options: OpenOptions
): Effect.Effect<SessionTools, never, Scope.Scope> =>
  Effect.gen(function* () {
    const allowed: Allowed = (caller) => caller !== null && deps.callers().includes(caller);
    const open: Array<Hosted> = [];

    for (const server of yield* serversFor(deps.servers, options, allowed)) {
      const name = serverName(server.base, options.sessionId);

      if (yield* hostEndpoint(deps.client, { name, cwd: deps.cwd }, server.endpoint))
        open.push(server);
      else yield* Effect.logWarning(`session ${options.sessionId}: OpenCode didn't take ${name}`);
    }

    return {
      browserAction: open.some((s) => s.base === BROWSER_MCP_NAME)
        ? `${serverName(BROWSER_MCP_NAME, options.sessionId)}_call`
        : null,
      rules: (mode) => [
        HIDE_ALL,
        ...open.flatMap((server) => {
          const name = serverName(server.base, options.sessionId);
          const base = rule(`${name}_*`, effectFor(mode, server.asks));

          return server.base === BROWSER_MCP_NAME
            ? [base, rule(`${name}_search`, "allow"), rule(`${name}_describe`, "allow")]
            : [base];
        }),
      ],
      instructions:
        open.length === 0
          ? null
          : [
              namesNote(
                options.sessionId,
                open.map((server) => server.base)
              ),
              ...open.flatMap((s) => (s.instructions === undefined ? [] : [s.instructions])),
            ].join("\n\n"),
    };
  });

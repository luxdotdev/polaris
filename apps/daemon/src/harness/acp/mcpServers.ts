/**
 * The `mcpServers` an ACP session is handed: each Daemon server as its own stdio entry, or, for a
 * Harness with `toolGateway`, all of them behind one `polaris mcp-gateway` entry (README, MCP servers).
 */
import { Effect, type Scope } from "effect";
import type { BackendSpec, HttpBackend } from "../../cli/mcpGateway/file.ts";
import type { HarnessError, OpenOptions } from "../HarnessDriver.ts";
import type { ToolServers } from "../toolServers.ts";
import type { BridgeFiles } from "./bridgeFiles.ts";
import { gatewayNamesNote } from "../../constellation/skills/preamble.ts";
import { acpConstellation, setupFailed } from "./constellation.ts";
import type { AcpHarness } from "./harnesses.ts";
import type * as P from "./protocol.ts";
import { acpToolBackends, acpToolServers } from "./toolServers.ts";

export interface AcpMcpServers {
  readonly mcpServers: ReadonlyArray<P.McpServerStdio>;
  /** The context block the first Turn after start or resume carries. */
  readonly context: string;
}

const COULD_NOT_SET_UP = "This session's Polaris tools couldn't be set up";

/** A worker without its Constellation's tools can't claim: their entries failing fails the open. */
const separate = (
  bridge: BridgeFiles,
  harness: AcpHarness,
  options: OpenOptions,
  attachments: ReadonlyArray<HttpBackend>,
  tools: ReadonlyArray<BackendSpec>
) =>
  Effect.gen(function* () {
    const polaris = yield* Effect.forEach(attachments, (a) =>
      bridge.hold(options.sessionId, a.name, a.url)
    ).pipe(Effect.mapError((e) => setupFailed(harness, COULD_NOT_SET_UP, e)));

    return [...polaris, ...(yield* acpToolServers(bridge, options, tools))];
  });

/** One entry for every backend; without an attachment, a file that can't be written only drops tools. */
const gateway = (
  bridge: BridgeFiles,
  harness: AcpHarness,
  options: OpenOptions,
  attachments: ReadonlyArray<HttpBackend>,
  tools: ReadonlyArray<BackendSpec>
) => {
  const backends = [...attachments, ...tools];

  if (backends.length === 0) return Effect.succeed([]);

  return bridge.holdGateway(options.sessionId, backends).pipe(
    Effect.map((entry) => [entry]),
    Effect.catchCause((cause) =>
      attachments.length > 0
        ? Effect.fail(setupFailed(harness, COULD_NOT_SET_UP, cause))
        : Effect.as(Effect.logWarning(`session ${options.sessionId}: no Polaris tools`, cause), [])
    )
  );
};

export const acpMcpServers = (
  bridge: BridgeFiles,
  toolServers: ToolServers,
  harness: AcpHarness,
  options: OpenOptions
): Effect.Effect<AcpMcpServers, HarnessError, Scope.Scope> =>
  Effect.gen(function* () {
    const { backends: attachments, context } = yield* acpConstellation(harness, options);
    const tools = yield* acpToolBackends(toolServers, options);
    const build = harness.toolGateway === true ? gateway : separate;

    const mcpServers = yield* build(bridge, harness, options, attachments, tools);
    const gated = harness.toolGateway === true && mcpServers.length > 0;

    return { mcpServers, context: gated ? `${context}\n\n${gatewayNamesNote}` : context };
  });

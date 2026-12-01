/**
 * The Constellation tools for an ACP session: each attachment's per-Host loopback MCP goes into
 * `mcpServers` as a stdio bridge entry, and its instructions into the first Turn's context block.
 */
import { Effect, type Scope } from "effect";
import { polarisInstructions, sessionAttachments } from "../../constellation/skills/preamble.ts";
import { HarnessError, type OpenOptions } from "../HarnessDriver.ts";
import type { BridgeFiles } from "./bridgeFiles.ts";
import type { AcpHarness } from "./harnesses.ts";
import type * as P from "./protocol.ts";

export interface AcpConstellation {
  readonly mcpServers: ReadonlyArray<P.McpServerStdio>;
  /** The context block the first Turn after start or resume carries. */
  readonly context: string;
}

/** A session whose tools can't be handed over doesn't open: a worker without them can't claim. */
export const acpConstellation = (
  bridge: BridgeFiles,
  harness: AcpHarness,
  options: OpenOptions
): Effect.Effect<AcpConstellation, HarnessError, Scope.Scope> =>
  Effect.gen(function* () {
    const attachments = sessionAttachments(options);

    const fail = (message: string, cause?: unknown) =>
      new HarnessError(
        cause === undefined
          ? { harness: harness.kind, message }
          : { harness: harness.kind, message, cause }
      );

    if (attachments.some((a) => a.sessionId !== options.sessionId))
      return yield* fail("Constellation attachment belongs to another session");

    const mcpServers = yield* Effect.forEach(attachments, (a, index) =>
      bridge.hold(options.sessionId, `polaris${index === 0 ? "" : `_${index}`}`, a.url)
    ).pipe(Effect.mapError((e) => fail("This session's Polaris tools couldn't be set up", e)));

    return { mcpServers, context: polarisInstructions({ constellations: attachments }) };
  });

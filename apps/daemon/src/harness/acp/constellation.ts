/**
 * The Constellation tools for an ACP session: each attachment's per-Host loopback MCP is a
 * backend named `polaris`, `polaris_1`, …, and its instructions go into the first Turn's context block.
 */
import { Effect } from "effect";
import type { HttpBackend } from "../../cli/mcpGateway/file.ts";
import { polarisInstructions, sessionAttachments } from "../../constellation/skills/preamble.ts";
import { HarnessError, type OpenOptions } from "../HarnessDriver.ts";
import type { AcpHarness } from "./harnesses.ts";

export interface AcpConstellation {
  readonly backends: ReadonlyArray<HttpBackend>;
  /** The context block the first Turn after start or resume carries. */
  readonly context: string;
}

export const setupFailed = (harness: AcpHarness, message: string, cause?: unknown) =>
  new HarnessError(
    cause === undefined
      ? { harness: harness.kind, message }
      : { harness: harness.kind, message, cause }
  );

/** An attachment that belongs to another session refuses the open. */
export const acpConstellation = (
  harness: AcpHarness,
  options: OpenOptions
): Effect.Effect<AcpConstellation, HarnessError> =>
  Effect.gen(function* () {
    const attachments = sessionAttachments(options);

    if (attachments.some((a) => a.sessionId !== options.sessionId))
      return yield* setupFailed(harness, "Constellation attachment belongs to another session");

    return {
      backends: attachments.map((a, index) => ({
        name: `polaris${index === 0 ? "" : `_${index}`}`,
        url: a.url,
      })),
      context: polarisInstructions({ constellations: attachments }),
    };
  });

/** fx's own notices about its skills and context, which it sends as `agent_message_chunk`s. */
import type { SessionId } from "@polaris/protocol";
import { Effect } from "effect";

// Measured on fx 0.0.19: each is a whole chunk, under a message id the reply doesn't use.
const DIAGNOSTIC =
  /^(?:skill discovery warning: |\[context\] (?:skill|project instruction|MCP|additional MCP|toolbox)\b)/i;

/** The notice in a chunk that holds nothing else, without its blank lines; null for reply text. */
export const fxDiagnostic = (chunk: string): string | null => {
  const lines = chunk.split("\n").filter((line) => line.trim() !== "");

  return lines.length > 0 && lines.every((line) => DIAGNOSTIC.test(line)) ? lines.join("\n") : null;
};

export const logFxDiagnostic = (sessionId: SessionId, text: string) =>
  Effect.logInfo(`session ${sessionId}: fx: ${text}`);

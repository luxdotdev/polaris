import {
  crashSignatureFromFrames,
  crashSignatureFromStack,
} from "@polaris/feedback/crashSignature";
import type { CrashStack } from "@polaris/telemetry/crashStack";
import { scrubStack } from "./diagnostics/scrub.ts";

/** Use the same mapped frames as Diagnostics in the binary. Source builds have no embedded map. */
export const signatureOf = (error: CrashStack) => {
  const mapped = crashSignatureFromFrames(scrubStack(error));

  if (mapped !== null) return mapped;

  const header =
    error.name === "" ? error.message : [error.name, error.message].filter(Boolean).join(": ");

  if (!error.stack.startsWith(header)) return null;

  return crashSignatureFromStack(error.stack.slice(header.length));
};

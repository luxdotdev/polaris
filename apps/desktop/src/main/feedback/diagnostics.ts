/**
 * The opt-in diagnostics bundle (ADR 0145): this app's crash log, redacted, as a log tail, and
 * the Crash Signatures of its recent stacks. Nothing else on the machine is read.
 */
import {
  type CrashSignature,
  crashSignatureFromStack,
  type DiagnosticsBundle,
  FEEDBACK_MAX_DIAGNOSTICS_LOG_LINES,
  FEEDBACK_MAX_RECENT_CRASH_SIGNATURES,
  FEEDBACK_SCHEMA_VERSION,
} from "@polaris/feedback";
import { Option, Schema } from "effect";
import { crashLogText, type DiagnosticsSaver } from "../diagnostics/index.ts";

const LINE_MAX = 2_000;

const CrashLine = Schema.Struct({ stack: Schema.optionalKey(Schema.String) });

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(CrashLine));

const signaturesOf = (lines: ReadonlyArray<string>): ReadonlyArray<CrashSignature> => {
  const seen: Array<CrashSignature> = [];

  for (const line of lines.toReversed()) {
    const stack = Option.getOrUndefined(decodeLine(line))?.stack;
    const signature = stack === undefined ? null : crashSignatureFromStack(stack);

    if (signature !== null && !seen.includes(signature)) seen.push(signature);

    if (seen.length === FEEDBACK_MAX_RECENT_CRASH_SIGNATURES) break;
  }

  return seen;
};

/** The bundle from the crash log; its lines are redacted the way Export diagnostics redacts them. */
export const diagnosticsBundle = (
  saver: Pick<DiagnosticsSaver, "logsDir" | "redaction">
): DiagnosticsBundle => {
  const lines = crashLogText(saver)
    .split("\n")
    .filter((line) => line.length > 0);

  return {
    schemaVersion: FEEDBACK_SCHEMA_VERSION,
    logTail: lines.slice(-FEEDBACK_MAX_DIAGNOSTICS_LOG_LINES).map((l) => l.slice(0, LINE_MAX)),
    recentCrashSignatures: signaturesOf(lines),
  };
};

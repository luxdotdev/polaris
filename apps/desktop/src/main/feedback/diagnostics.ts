/**
 * The opt-in diagnostics bundle (ADR 0145): an allowlisted tail of this app's crash log, only
 * Polaris's own lines and fields, with paths, emails and hostnames removed, plus recent Crash
 * Signatures. Stacks never leave; nothing else on the machine is read.
 */
import {
  CrashSignature,
  crashSignatureFromStack,
  type DiagnosticsBundle,
  FEEDBACK_MAX_DIAGNOSTICS_LOG_LINES,
  FEEDBACK_MAX_RECENT_CRASH_SIGNATURES,
  FEEDBACK_SCHEMA_VERSION,
} from "@polaris/feedback";
import { type RedactionContext, redactDiagnostics } from "@polaris/protocol";
import { Option, Predicate, Schema } from "effect";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CRASH_LOG, CRASH_LOG_PREVIOUS } from "../crashes/log.ts";

/** What the bundle reads: the crash log's directory, how to redact it, and the local signatures. */
export interface FeedbackDiagnosticsSource {
  readonly logsDir: string;
  readonly redaction: RedactionContext;
  /** This machine's hostname, removed wherever it appears. */
  readonly hostname?: string;
  /** Crash Signatures kept locally (this app's and its Daemons'), newest first. */
  readonly recentSignatures?: () => ReadonlyArray<CrashSignature>;
}

const MESSAGE_MAX = 600;

const Detail = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number]));

const CrashLine = Schema.Struct({
  at: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  platform: Schema.optionalKey(Schema.String),
  process: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  pane: Schema.optionalKey(Schema.String),
  stack: Schema.optionalKey(Schema.String),
  externalFrames: Schema.optionalKey(Schema.Number),
  signature: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Detail),
});

type CrashLine = typeof CrashLine.Type;

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(CrashLine));

const isSignature = Schema.is(CrashSignature);

/** The entries Polaris itself writes (crashes/index.ts), as `process:kind`; others are dropped. */
const KINDS = new Set([
  "renderer:boundary",
  "renderer:error",
  "renderer:unhandledrejection",
  "main:render-process-gone",
  "main:unresponsive",
  "main:responsive",
  "main:preload-error",
  "main:console-error",
]);

const PLATFORMS = new Set(["darwin", "win32", "linux"]);

const APP_ORIGIN = "app://polaris/";

/** A console error counts only from the app's own pages, never a Visualization's frame. */
const fromPolaris = (line: CrashLine) => {
  if (line.process === undefined || line.kind === undefined) return false;

  if (!KINDS.has(`${line.process}:${line.kind}`)) return false;

  if (line.kind !== "console-error") return true;
  const source = line.detail?.["source"];

  return (
    Predicate.isString(source) &&
    source.startsWith(APP_ORIGIN) &&
    !source.startsWith(`${APP_ORIGIN}frame/`)
  );
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const URL_PATTERN = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>()]*/gi;

const SCRUBS: ReadonlyArray<readonly [RegExp, string]> = [
  // oxlint-disable-next-line no-control-regex -- control characters are what this removes
  [/[\u0000-\u001f\u007f]/g, " "],
  [/[\w.+-]+@[a-z\d-]+(?:\.[a-z\d-]+)+/gi, "[email]"],
  [/\b[a-z]:[\\/][^\s"'<>|]*/gi, "[path]"],
  [/\\\\[^\s"'<>|]+/g, "[path]"],
  // A whole whitespace- or quote-delimited token once it holds a slash; fails closed on "and/or".
  [/[^\s"'`<>]*[/\\][^\s"'`<>]*/g, "[path]"],
  [/~(?=$|[^\w-])/g, "[path]"],
  [/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "[ip]"],
  // Any dotted name ending in letters, not a list of TLDs: `obj.prop` goes too, which is safe.
  [/\b(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,24}\b/gi, "[host]"],
];

/** Secrets and the home directory first, then every path, URL, email, IP and hostname. */
export const scrubDiagnosticText = (
  text: string,
  source: Pick<FeedbackDiagnosticsSource, "redaction" | "hostname">
): string => {
  let safe = redactDiagnostics(text.replace(URL_PATTERN, "[url]"), source.redaction);
  const host = source.hostname?.trim();

  if (host !== undefined && host.length > 1)
    safe = safe.replace(new RegExp(escape(host), "gi"), "[host]");

  for (const [pattern, replacement] of SCRUBS) safe = safe.replace(pattern, replacement);

  return safe.length <= MESSAGE_MAX ? safe : `${safe.slice(0, MESSAGE_MAX - 1)}…`;
};

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;

const VERSION = /^[\w.+-]{1,64}$/;

/** One crash-log line as Feedback sends it: only allowlisted fields, every string scrubbed. */
const feedbackLine = (line: CrashLine, source: FeedbackDiagnosticsSource): string => {
  const scrub = (text: string) => scrubDiagnosticText(text, source);
  const reason = line.detail?.["reason"];
  const exitCode = line.detail?.["exitCode"];

  const fields: Record<string, string | number> = {};

  if (line.at !== undefined && ISO.test(line.at)) fields["at"] = line.at;

  if (line.version !== undefined && VERSION.test(line.version)) fields["version"] = line.version;

  if (line.platform !== undefined && PLATFORMS.has(line.platform))
    fields["platform"] = line.platform;
  fields["process"] = line.process ?? "";
  fields["kind"] = line.kind ?? "";
  fields["message"] = scrub(line.message ?? "");

  if (line.pane !== undefined) fields["pane"] = scrub(line.pane).slice(0, 80);

  if (line.externalFrames !== undefined) fields["externalFrames"] = line.externalFrames;

  if (line.signature !== undefined && isSignature(line.signature))
    fields["signature"] = line.signature;

  if (Predicate.isString(reason)) fields["reason"] = scrub(reason).slice(0, 80);

  if (Predicate.isNumber(exitCode)) fields["exitCode"] = exitCode;

  return JSON.stringify(fields);
};

const signatureOf = (line: CrashLine): CrashSignature | null => {
  if (line.signature !== undefined && isSignature(line.signature)) return line.signature;

  return line.stack === undefined ? null : crashSignatureFromStack(line.stack);
};

/** Newest first, each once: the local list, then the log's, up to the bundle's limit. */
const recentSignatures = (
  lines: ReadonlyArray<CrashLine>,
  kept: ReadonlyArray<CrashSignature>
): ReadonlyArray<CrashSignature> => {
  const logged = lines.toReversed().map(signatureOf);
  const seen: Array<CrashSignature> = [];

  for (const signature of [...kept, ...logged]) {
    if (seen.length === FEEDBACK_MAX_RECENT_CRASH_SIGNATURES) break;

    if (signature !== null && !seen.includes(signature)) seen.push(signature);
  }

  return seen;
};

/** The raw log; every field is redacted as it is copied out, never the JSON around it. */
const readLog = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/** The bundle Feedback uploads; only Polaris's own crash-log lines, rebuilt from an allowlist. */
export const diagnosticsBundle = (source: FeedbackDiagnosticsSource): DiagnosticsBundle => {
  const names = source.logsDir === "" ? [] : [CRASH_LOG_PREVIOUS, CRASH_LOG];

  const lines = names
    .map((name) => readLog(join(source.logsDir, name)))
    .join("")
    .split("\n")
    .flatMap((text) => Option.toArray(decodeLine(text)))
    .filter(fromPolaris);

  return {
    schemaVersion: FEEDBACK_SCHEMA_VERSION,
    logTail: lines
      .slice(-FEEDBACK_MAX_DIAGNOSTICS_LOG_LINES)
      .map((line) => feedbackLine(line, source)),
    recentCrashSignatures: recentSignatures(lines, source.recentSignatures?.() ?? []),
  };
};

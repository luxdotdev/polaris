/**
 * Export diagnostics (Settings → Hosts, ENG-1133): the Daemon's redacted logs and a CSV of
 * its recent Turns, which the Desktop App bundles with its own crash log for the user to send.
 * Token-less Clients with user access only (`grants.ts`, `userAccess.ts`).
 */
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { scrubCredentials } from "./dataValues.ts";

/** One file of the bundle, already redacted. */
export class DiagnosticsFile extends Schema.Class<DiagnosticsFile>("DiagnosticsFile")({
  /** A plain file name (`daemon.err.log`, `turns.csv`), never a path. */
  name: Schema.String.check(Schema.isPattern(/^[\w.-]+$/)),
  text: Schema.String,
}) {}

export class DiagnosticsBundle extends Schema.Class<DiagnosticsBundle>("DiagnosticsBundle")({
  files: Schema.Array(DiagnosticsFile),
  /** Rows in `turns.csv`. */
  turns: Schema.Int,
}) {}

export class DiagnosticsError extends Schema.TaggedError<DiagnosticsError>()("DiagnosticsError", {
  message: Schema.String,
}) {}

export const ExportDiagnostics = Rpc.make("host.diagnostics.export", {
  payload: {},
  success: DiagnosticsBundle,
  error: DiagnosticsError,
});

export class DiagnosticsRpcs extends RpcGroup.make(ExportDiagnostics) {}

/** What a machine's own text may hold that the bundle must not. */
export interface RedactionContext {
  /** The home directory, shown as `~`. */
  readonly home: string | null;
  /** Values to cut wherever they appear: the process's secret-looking environment values. */
  readonly secrets: ReadonlyArray<string>;
}

const SECRET_NAME = /token|secret|passw|_pwd$|key|auth|credential|cookie|session|private/i;

/** The values of environment variables whose names look secret, longest first. */
export const environmentSecrets = (
  env: Readonly<Record<string, string | undefined>>
): ReadonlyArray<string> =>
  Object.entries(env)
    .flatMap(([name, value]) =>
      SECRET_NAME.test(name) && value !== undefined && value.length >= 6 ? [value] : []
    )
    .sort((a, b) => b.length - a.length);

/** Token shapes of the services agents use, whatever variable they came from. */
const SERVICE_TOKENS = [
  /\b(?:sk|pk|rk)-[\w-]{16,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z\d]{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bxox[abposr]-[\w-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z\d]{16}\b/g,
  /\bAIza[\w-]{30,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // A log cut to its tail can start inside a key's body.
  /^[A-Za-z\d+/=\s]*-----END [A-Z ]*PRIVATE KEY-----/g,
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Cuts secrets, tokens and environment values out of log text, and shows the home directory
 * as `~`. Applied to every file of the bundle, on the machine that wrote it.
 */
export const redactDiagnostics = (text: string, context: RedactionContext): string => {
  let safe = text;

  for (const secret of context.secrets) safe = safe.split(secret).join("[redacted]");

  for (const pattern of SERVICE_TOKENS) safe = safe.replace(pattern, "[redacted token]");

  safe = safe
    .replace(/\b(bearer|basic)(\s+)[^\s"',;]{8,}/gi, "$1$2[redacted]")
    .replace(/\b(authorization\s*[:=]\s*)(?!bearer|basic)[^\s"',;]+/gi, "$1[redacted]")
    .replace(/\b([A-Z][A-Z\d_]{2,})=("[^"]*"|'[^']*'|[^\s"',;]+)/g, "$1=[redacted]")
    .replace(
      /(["']?\b[\w-]*(?:token|secret|password|api[_-]?key)["']?\s*:\s*)"[^"]*"/gi,
      '$1"[redacted]"'
    );

  safe = scrubCredentials(safe);

  const home = context.home?.replace(/[\\/]+$/, "");

  return home === undefined || home.length < 2
    ? safe
    : safe.replace(new RegExp(`${escape(home)}(?=$|[\\\\/\\s"':])`, "g"), "~");
};

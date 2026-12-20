import { Predicate, Schema } from "effect";
import { TelemetryChannel } from "./consent.ts";
import { CrashPackage, isCrashFile, type CrashLocation } from "./crashSources.ts";
import type { CrashStack } from "./crashStack.ts";

import { InstallationIdentityPublic, ReportSignatures } from "./identity/wire.ts";
import { PerformanceClass } from "./performanceClass.ts";
import { AppVersion, ErrorTag, ProcessKind, UtcHour } from "./schema.ts";

export * from "./crashSources.ts";

export { crashStackOf, type CrashStack } from "./crashStack.ts";

const Position = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000_000 }));

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]{0,119}$/;

const ANONYMOUS_FUNCTION_NAMES = new Set([
  "",
  "anonymous",
  "<anonymous>",
  "(anonymous)",
  "?",
  "eval",
]);

/** Extracts a single JS identifier from a V8/Bun/JSC frame name, or `null` when anonymous/invalid. */
export const sanitizeCrashFunctionName = (raw: string): string | null => {
  const cleaned = raw
    .trim()
    .replace(/\s+\[as [^\]]+\]$/, "")
    .replace(/\b0x[0-9a-fA-F]+\b/g, "")
    .replace(/^(?:async\s+|new\s+|get\s+|set\s+|bound\s+)+/, "")
    .trim();

  const parts = cleaned.split(".");

  const candidate =
    parts.length > 1 && parts.slice(0, -1).every((part) => identifier.test(part))
      ? (parts[parts.length - 1] ?? "")
      : cleaned;

  if (ANONYMOUS_FUNCTION_NAMES.has(candidate)) return null;

  return identifier.test(candidate) ? candidate : null;
};

/** Normalizes a frame function name to a single valid `CrashFrame` identifier (`"anonymous"` fallback). */
export const normalizeCrashFunctionName = (raw: string): string =>
  sanitizeCrashFunctionName(raw) ?? "anonymous";

export const EXTERNAL_CRASH_FRAME = Object.freeze({
  package: CrashPackage.make("external"),
  file: "unknown",
  line: 0,
  column: 0,
  fn: "unknown",
});

export const CrashFrame = Schema.Struct({
  package: CrashPackage,
  file: Schema.String,
  line: Position,
  column: Position,
  fn: Schema.String,
}).check(
  Schema.makeFilter((frame) => {
    if (frame.package === "external") {
      return (
        frame.file === "unknown" && frame.line === 0 && frame.column === 0 && frame.fn === "unknown"
      );
    }

    return isCrashFile(frame.file) && identifier.test(frame.fn);
  })
);

export const sanitizeProfileFunction = (name: string): string =>
  sanitizeCrashFunctionName(name) ?? "(anonymous)";

const frameLines = ({ stack, message, name }: CrashStack): ReadonlyArray<string> => {
  const errorName = name ?? /^[A-Za-z_$][A-Za-z0-9_$]*(?=: |\r?\n|$)/.exec(stack)?.[0];

  if (errorName === undefined) return [];

  const header =
    errorName === "" ? message : message === "" ? errorName : `${errorName}: ${message}`;

  if (!stack.startsWith(header)) return [];
  const separator = /^\r?\n/.exec(stack.slice(header.length));

  return separator === null ? [] : stack.slice(header.length + separator[0].length).split(/\r?\n/);
};

export interface CrashPosition {
  readonly line: number;
  readonly column: number;
}

export type ResolveCrashPosition = (
  location: string,
  position: CrashPosition
) => (CrashLocation & CrashPosition) | null;

const clampPosition = (raw: string | undefined): number => Math.min(10_000_000, Number(raw ?? 0));

const scrubFrame = (body: string, locate: ResolveCrashPosition): typeof CrashFrame.Type => {
  const open = body.endsWith(")") ? body.lastIndexOf(" (") : -1;
  const target = open < 0 ? body : body.slice(open + 2, -1);
  const coords = /^(.*?):(\d+)(?::(\d+))?$/.exec(target);

  if (coords?.[1] === undefined) return EXTERNAL_CRASH_FRAME;

  const mapped = locate(coords[1], {
    line: clampPosition(coords[2]),
    column: clampPosition(coords[3]),
  });

  if (mapped === null || mapped.package === "external") return EXTERNAL_CRASH_FRAME;

  const fn = open < 0 ? "anonymous" : normalizeCrashFunctionName(body.slice(0, open));

  return { ...mapped, fn };
};

export const MAX_CRASH_FRAMES = 64;

/** Without the actual message boundary, a formatted stack cannot safely be parsed. */
export const scrubCrashStack = (
  input: CrashStack | string | null | undefined,
  locate: ResolveCrashPosition,
  maxFrames = MAX_CRASH_FRAMES
): ReadonlyArray<typeof CrashFrame.Type> => {
  if (input === null || input === undefined || Predicate.isString(input)) return [];
  const lines = frameLines(input);

  if (lines.some((line) => !line.startsWith("    at "))) return [];

  return lines
    .slice(0, Math.max(0, Math.min(MAX_CRASH_FRAMES, maxFrames)))
    .map((line) => scrubFrame(line.slice(7), locate));
};

export const CrashReport = Schema.Struct({
  tag: ErrorTag,
  processKind: ProcessKind,
  appVersion: AppVersion,
  channel: TelemetryChannel,
  performanceClass: PerformanceClass,
  hour: UtcHour,
  frames: Schema.Array(CrashFrame).check(Schema.isMaxLength(MAX_CRASH_FRAMES)),
});

export type CrashReport = typeof CrashReport.Type;

export const SignedCrashReport = Schema.Struct({
  identity: InstallationIdentityPublic,
  report: CrashReport,
  signatures: ReportSignatures,
});

export const crashSigningBytes = (report: CrashReport) =>
  new TextEncoder().encode(
    JSON.stringify([
      "polaris.telemetry.crash.v1",
      report.tag,
      report.processKind,
      report.appVersion,
      report.channel,
      report.performanceClass,
      report.hour,
      report.frames.map((frame) => [frame.package, frame.file, frame.line, frame.column, frame.fn]),
    ])
  );

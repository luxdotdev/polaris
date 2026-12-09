import { Predicate, Schema } from "effect";
import { TelemetryChannel } from "./consent.ts";
import type { CrashStack } from "./crashStack.ts";

export { crashStackOf, type CrashStack } from "./crashStack.ts";

import { InstallationIdentityPublic, ReportSignatures } from "./identity/wire.ts";
import { PerformanceClass } from "./performanceClass.ts";
import { AppVersion, ErrorTag, ProcessKind, UtcHour } from "./schema.ts";

export const CrashPackage = Schema.Literals([
  "@polaris/accounts",
  "@polaris/bench",
  "@polaris/client",
  "@polaris/daemon",
  "@polaris/desktop",
  "@polaris/docs",
  "@polaris/even-g2",
  "@polaris/gateway",
  "@polaris/lint-config",
  "@polaris/mobile",
  "@polaris/predict",
  "@polaris/protocol",
  "@polaris/relay",
  "@polaris/sdk",
  "@polaris/site",
  "@polaris/spec",
  "@polaris/syntax-diff",
  "@polaris/telemetry",
  "@polaris/tooling",
  "@polaris/ui",
  "@polaris/visualization",
  "polaris",
  "external",
]);

export type CrashPackage = typeof CrashPackage.Type;

const Position = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000_000 }));

// The build verifies Daemon entries against its emitted sourcemaps. Desktop entries are its bundle outputs.
export const DAEMON_CRASH_FILES = Object.freeze([
  "src/main.ts",
  "src/engine/session.ts",
  "src/telemetry/diagnostics/scrub.ts",
  "src/telemetry/rollup/accumulator.ts",
]);

export const DESKTOP_MAIN_CRASH_FILE = "out/main/index.js";

export const DESKTOP_PRELOAD_CRASH_FILE = "out/preload/index.cjs";

export const DESKTOP_DIAGNOSTICS_SOURCE = "src/main/telemetry/diagnostics/scrub.ts";

const shippedFiles = new Map<string, ReadonlySet<string>>([
  ["@polaris/daemon", new Set(DAEMON_CRASH_FILES)],
  [
    "@polaris/desktop",
    new Set([DESKTOP_MAIN_CRASH_FILE, DESKTOP_PRELOAD_CRASH_FILE, DESKTOP_DIAGNOSTICS_SOURCE]),
  ],
]);

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]{0,119}$/;

const sanitizeFunctionName = (raw: string): string => {
  const name = raw.replace(/^(?:async |new |get |set )+/, "");

  return identifier.test(name) ? name : "<anonymous>";
};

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

    return (
      shippedFiles.get(frame.package)?.has(frame.file) === true &&
      (frame.fn === "<anonymous>" || identifier.test(frame.fn))
    );
  })
);

export const sanitizeProfileFunction = (name: string): string => {
  const cleaned = sanitizeFunctionName(name);

  return cleaned === "<anonymous>" ? "(anonymous)" : cleaned;
};

const frameLines = ({ stack, message, name }: CrashStack): ReadonlyArray<string> => {
  const errorName = name ?? /^[A-Za-z_$][A-Za-z0-9_$]*(?=: |\r?\n|$)/.exec(stack)?.[0];

  if (errorName === undefined) return [];

  const header =
    errorName === "" ? message : message === "" ? errorName : `${errorName}: ${message}`;

  if (!stack.startsWith(header)) return [];
  const separator = /^\r?\n/.exec(stack.slice(header.length));

  return separator === null ? [] : stack.slice(header.length + separator[0].length).split(/\r?\n/);
};

export interface CrashLocation {
  readonly package: CrashPackage;
  readonly file: string;
}

const clampPosition = (raw: string | undefined): number => Math.min(10_000_000, Number(raw ?? 0));

const scrubFrame = (
  body: string,
  locate: (location: string) => CrashLocation | null
): typeof CrashFrame.Type => {
  const open = body.endsWith(")") ? body.lastIndexOf(" (") : -1;
  const target = open < 0 ? body : body.slice(open + 2, -1);
  const coords = /^(.*?):(\d+)(?::(\d+))?$/.exec(target);

  if (coords?.[1] === undefined) return EXTERNAL_CRASH_FRAME;
  const mapped = locate(coords[1]);

  if (mapped === null) return EXTERNAL_CRASH_FRAME;

  return {
    ...mapped,
    line: clampPosition(coords[2]),
    column: clampPosition(coords[3]),
    fn: sanitizeFunctionName(open < 0 ? "" : body.slice(0, open)),
  };
};

export const MAX_CRASH_FRAMES = 64;

/** Without the actual message boundary, a formatted stack cannot safely be parsed. */
export const scrubCrashStack = (
  input: CrashStack | string | null | undefined,
  locate: (location: string) => CrashLocation | null,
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

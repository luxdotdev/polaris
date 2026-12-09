import { availableParallelism, totalmem } from "node:os";
import { fileURLToPath } from "node:url";
import {
  AppVersion,
  CrashReport,
  DAEMON_CRASH_FILES,
  performanceClass,
  scrubCrashStack,
  toUtcHour,
  type CrashLocation,
  type CrashStack,
  type ErrorTag,
  type PerformanceClass,
  type ProcessKind,
  type TelemetryChannel,
} from "@polaris/telemetry";
import { Option, Predicate, Schema } from "effect";

export { crashStackOf, EXTERNAL_CRASH_FRAME, MAX_CRASH_FRAMES } from "@polaris/telemetry";

const decodeVersion = Schema.decodeUnknownOption(AppVersion);

const decodeCrashReport = Schema.decodeUnknownSync(CrashReport, { onExcessProperty: "error" });

const shippedLocations = (): ReadonlyMap<string, CrashLocation> => {
  const locations = new Map<string, CrashLocation>();
  const source = import.meta.url.endsWith("/telemetry/diagnostics/scrub.ts");
  const compiled = /^(?:[A-Za-z]:)?\/(?:\$bunfs|~BUN)\/root\//.test(Bun.main.replaceAll("\\", "/"));

  for (const file of DAEMON_CRASH_FILES) {
    const mapped: CrashLocation = { package: "@polaris/daemon", file };

    if (source) {
      const url = new URL(`../../../${file}`, import.meta.url);
      locations.set(url.href, mapped);
      locations.set(fileURLToPath(url), mapped);
    } else if (compiled) {
      // buildFromRoot makes Bun's embedded sourcemap emit exact repo-relative paths.
      locations.set(`apps/daemon/${file}`, mapped);
    }
  }

  return locations;
};

const locations = shippedLocations();

export const mapLocationToPackage = (location: string): CrashLocation | null =>
  locations.get(location) ?? null;

export interface ScrubStackOptions {
  readonly message?: string;
  readonly maxFrames?: number;
}

export const scrubStack = (
  stack: CrashStack | string | null | undefined,
  options?: ScrubStackOptions
) => {
  const input =
    Predicate.isString(stack) && options?.message !== undefined
      ? { stack, message: options.message }
      : stack;

  return scrubCrashStack(input, mapLocationToPackage, options?.maxFrames);
};

export type CrashKind =
  | "uncaughtException"
  | "unhandledRejection"
  | "native-signal"
  | "ipc-error"
  | "store-error";

/** Maps a crash source kind into the closed `ErrorTag` enum; never reads free-text messages. */
export const classifyCrashTag = (kind: CrashKind): ErrorTag => {
  switch (kind) {
    case "uncaughtException":
      return "crash-uncaught";
    case "unhandledRejection":
      return "crash-unhandled-rejection";
    case "native-signal":
      return "crash-native-signal";
    case "ipc-error":
      return "ipc-error";
    case "store-error":
      return "store-error";
  }
};

export const currentPerformanceClass = (): PerformanceClass =>
  performanceClass({
    cores: availableParallelism(),
    memGB: totalmem() / 2 ** 30,
  });

export interface BuildCrashReportInput {
  readonly tag: ErrorTag;
  readonly stack?: CrashStack | string | null;
  readonly processKind: ProcessKind;
  readonly appVersion: string;
  readonly channel: TelemetryChannel;
  readonly performanceClass?: PerformanceClass;
  readonly nowMs: number;
}

/** Builds and strictly validates a scrubbed `CrashReport`, or returns `null` for non-semver versions. */
export const buildCrashReport = (input: BuildCrashReportInput): CrashReport | null => {
  const version = decodeVersion(input.appVersion);

  if (Option.isNone(version)) return null;

  return decodeCrashReport({
    tag: input.tag,
    processKind: input.processKind,
    appVersion: version.value,
    channel: input.channel,
    performanceClass: input.performanceClass ?? currentPerformanceClass(),
    hour: toUtcHour(input.nowMs),
    frames: scrubStack(input.stack),
  });
};

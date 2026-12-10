import { availableParallelism, totalmem } from "node:os";
import {
  CrashReport,
  crashSourceLocation,
  scrubCrashStack,
  type CrashLocation,
  type ResolveCrashPosition,
  type CrashStack,
} from "@polaris/telemetry/crash";
import { AppVersion, toUtcHour, type ErrorTag, type ProcessKind } from "@polaris/telemetry/schema";
import type { TelemetryChannel } from "@polaris/telemetry/consent";
import { performanceClass, type PerformanceClass } from "@polaris/telemetry/performanceClass";
import { Option, Predicate, Schema } from "effect";

export { crashStackOf, EXTERNAL_CRASH_FRAME, MAX_CRASH_FRAMES } from "@polaris/telemetry/crash";

const decodeVersion = Schema.decodeUnknownOption(AppVersion);

const decodeCrashReport = Schema.decodeUnknownSync(CrashReport, { onExcessProperty: "error" });

declare const POLARIS_DAEMON_CRASH_SOURCES: ReadonlyArray<string>;

const embeddedLocations = (): ReadonlyMap<string, CrashLocation> => {
  const locations = new Map<string, CrashLocation>();
  const compiled = /^(?:[A-Za-z]:)?\/(?:\$bunfs|~BUN)\/root\//.test(Bun.main.replaceAll("\\", "/"));

  if (!compiled) return locations;

  try {
    for (const path of POLARIS_DAEMON_CRASH_SOURCES) {
      const mapped = crashSourceLocation(path);

      if (mapped !== null) locations.set(path, mapped);
    }
  } catch {
    return new Map();
  }

  return locations;
};

const locations = embeddedLocations();

export const mapLocationToPackage = (location: string): CrashLocation | null =>
  locations.get(location) ?? null;

const resolvePosition: ResolveCrashPosition = (location, position) => {
  const mapped = mapLocationToPackage(location);

  return mapped === null ? null : { ...mapped, ...position };
};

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

  return scrubCrashStack(input, resolvePosition, options?.maxFrames);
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

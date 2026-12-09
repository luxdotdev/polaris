import { availableParallelism, totalmem } from "node:os";
import { fileURLToPath } from "node:url";
import {
  AppVersion,
  CrashReport,
  DESKTOP_DIAGNOSTICS_SOURCE,
  DESKTOP_MAIN_CRASH_FILE,
  DESKTOP_PRELOAD_CRASH_FILE,
  performanceClass,
  sanitizeProfileFunction,
  scrubCrashStack,
  toUtcHour,
  type CrashLocation,
  type CrashStack,
  type ErrorTag,
  type PerformanceClass,
  type TelemetryChannel,
} from "@polaris/telemetry";
import { Option, Schema } from "effect";
import { CRASH_MESSAGE_MAX } from "../../../shared/crash.ts";
import type { CrashEntry } from "../../crashes/index.ts";

export { EXTERNAL_CRASH_FRAME, MAX_CRASH_FRAMES } from "@polaris/telemetry";

const MAX_POSITION = 10_000_000;

const SYNTHETIC_PROFILE_NAMES = new Set(["(root)", "(program)", "(idle)", "(garbage collector)"]);

const decodeVersion = Schema.decodeUnknownOption(AppVersion);

const decodeCrashReport = Schema.decodeUnknownSync(CrashReport, { onExcessProperty: "error" });

const desktopLocations = (): ReadonlyMap<string, CrashLocation> => {
  const locations = new Map<string, CrashLocation>();

  const add = (url: URL, file: string) => {
    const mapped: CrashLocation = { package: "@polaris/desktop", file };
    locations.set(url.href, mapped);
    locations.set(fileURLToPath(url), mapped);
  };

  const self = new URL(import.meta.url);

  // The Desktop build puts this module in the main entry and ships a fixed sibling preload.
  if (self.pathname.endsWith(`/${DESKTOP_MAIN_CRASH_FILE}`)) {
    const root = new URL("../../", self);
    add(self, DESKTOP_MAIN_CRASH_FILE);
    add(new URL(DESKTOP_PRELOAD_CRASH_FILE, root), DESKTOP_PRELOAD_CRASH_FILE);
  } else if (self.pathname.endsWith(`/${DESKTOP_DIAGNOSTICS_SOURCE}`)) {
    add(self, DESKTOP_DIAGNOSTICS_SOURCE);
  }

  return locations;
};

const locations = desktopLocations();

export const mapDesktopLocation = (location: string): CrashLocation | null =>
  locations.get(location) ?? null;

export const scrubDesktopStack = (
  stack: CrashStack | string | null | undefined,
  maxFrames?: number
) => scrubCrashStack(stack, mapDesktopLocation, maxFrames);

export const currentDesktopPerformanceClass = (): PerformanceClass =>
  performanceClass({
    cores: availableParallelism(),
    memGB: totalmem() / 2 ** 30,
  });

export interface DesktopCrashMeta {
  readonly appVersion: string;
  readonly channel: TelemetryChannel;
  readonly performanceClass?: PerformanceClass;
  readonly nowMs: number;
}

/** Converts a Desktop `CrashEntry` into a scrubbed `CrashReport`, or `null` for non-crash entries. */
export const crashReportFromEntry = (
  entry: CrashEntry,
  meta: DesktopCrashMeta
): CrashReport | null => {
  const version = decodeVersion(meta.appVersion);

  if (Option.isNone(version)) return null;

  let tag: ErrorTag | null = null;
  let stack: string | null = null;

  if (entry.kind === "render-process-gone") {
    if (entry.detail?.reason === "clean-exit") return null;
    tag = "crash-native-signal";
  } else if (entry.kind === "unhandledrejection") {
    tag = "crash-unhandled-rejection";
    stack = entry.stack ?? null;
  } else if (
    entry.kind === "error" ||
    entry.kind === "boundary" ||
    entry.kind === "preload-error"
  ) {
    tag = "crash-uncaught";
    stack = entry.stack ?? null;
  }

  if (tag === null) return null;

  return decodeCrashReport({
    tag,
    processKind: "client",
    appVersion: version.value,
    channel: meta.channel,
    performanceClass: meta.performanceClass ?? currentDesktopPerformanceClass(),
    hour: toUtcHour(meta.nowMs),
    frames: scrubDesktopStack(
      stack === null || entry.message.length >= CRASH_MESSAGE_MAX
        ? null
        : { stack, message: entry.message }
    ),
  });
};

export interface MainCrashInput {
  readonly tag: ErrorTag;
  readonly stack?: CrashStack | string | null;
  readonly appVersion: string;
  readonly channel: TelemetryChannel;
  readonly performanceClass?: PerformanceClass;
  readonly nowMs: number;
}

export const buildMainCrashReport = (input: MainCrashInput): CrashReport | null => {
  const version = decodeVersion(input.appVersion);

  if (Option.isNone(version)) return null;

  return decodeCrashReport({
    tag: input.tag,
    processKind: "client",
    appVersion: version.value,
    channel: input.channel,
    performanceClass: input.performanceClass ?? currentDesktopPerformanceClass(),
    hour: toUtcHour(input.nowMs),
    frames: scrubDesktopStack(input.stack),
  });
};

const RawCallFrame = Schema.Struct({
  functionName: Schema.String,
  scriptId: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  url: Schema.String,
  lineNumber: Schema.Int,
  columnNumber: Schema.optionalKey(Schema.Int),
});

const RawCpuNode = Schema.Struct({
  id: Schema.Int,
  callFrame: RawCallFrame,
  hitCount: Schema.optionalKey(Schema.Int),
  children: Schema.optionalKey(Schema.Array(Schema.Int)),
});

export const RawDesktopCpuProfile = Schema.Struct({
  nodes: Schema.Array(RawCpuNode),
  startTime: Schema.Finite,
  endTime: Schema.Finite,
  samples: Schema.optionalKey(Schema.Array(Schema.Int)),
  timeDeltas: Schema.optionalKey(Schema.Array(Schema.Finite)),
});

export type RawDesktopCpuProfile = typeof RawDesktopCpuProfile.Type;

export interface ScrubbedDesktopCallFrame {
  readonly functionName: string;
  readonly scriptId: string;
  readonly url: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
}

export interface ScrubbedDesktopCpuNode {
  readonly id: number;
  readonly callFrame: ScrubbedDesktopCallFrame;
  readonly hitCount?: number;
  readonly children?: ReadonlyArray<number>;
}

export interface ScrubbedDesktopCpuProfile {
  readonly nodes: ReadonlyArray<ScrubbedDesktopCpuNode>;
  readonly startTime: number;
  readonly endTime: number;
  readonly samples: ReadonlyArray<number>;
  readonly timeDeltas: ReadonlyArray<number>;
}

const decodeRawProfile = Schema.decodeUnknownOption(RawDesktopCpuProfile);

const clampProfileNumber = (value: number | undefined): number => {
  if (value === undefined || !Number.isFinite(value) || value < 0) return -1;

  return Math.min(MAX_POSITION, Math.trunc(value));
};

interface MutableDesktopNode {
  id: number;
  callFrame: ScrubbedDesktopCallFrame;
  hitCount?: number;
  children?: ReadonlyArray<number>;
}

const scrubDesktopNode = (node: typeof RawCpuNode.Type): ScrubbedDesktopCpuNode => {
  const mapped = mapDesktopLocation(node.callFrame.url);

  let callFrame: ScrubbedDesktopCallFrame;

  if (mapped !== null) {
    callFrame = {
      functionName: sanitizeProfileFunction(node.callFrame.functionName),
      scriptId: "0",
      url: `${mapped.package}/${mapped.file}`,
      lineNumber: clampProfileNumber(node.callFrame.lineNumber),
      columnNumber: clampProfileNumber(node.callFrame.columnNumber),
    };
  } else if (
    node.callFrame.url === "" &&
    SYNTHETIC_PROFILE_NAMES.has(node.callFrame.functionName)
  ) {
    callFrame = {
      functionName: node.callFrame.functionName,
      scriptId: "0",
      url: "",
      lineNumber: -1,
      columnNumber: -1,
    };
  } else {
    callFrame = {
      functionName: "(external)",
      scriptId: "0",
      url: "",
      lineNumber: -1,
      columnNumber: -1,
    };
  }

  const out: MutableDesktopNode = { id: node.id, callFrame };

  if (node.hitCount !== undefined && node.hitCount >= 0) out.hitCount = node.hitCount;

  if (node.children !== undefined) out.children = [...node.children];

  return out;
};

/** Scrubs a Desktop main-process `.cpuprofile`, stripping user paths, external names and free text. */
export const scrubDesktopCpuProfile = (
  raw: RawDesktopCpuProfile | Schema.Json
): ScrubbedDesktopCpuProfile | null => {
  const decoded = decodeRawProfile(raw);

  if (Option.isNone(decoded)) return null;

  const profile = decoded.value;
  const samples = profile.samples ?? [];
  const timeDeltas = profile.timeDeltas ?? [];

  if (samples.length !== timeDeltas.length) return null;
  const startTime = Math.max(0, profile.startTime);
  const endTime = Math.max(startTime, profile.endTime);

  return {
    nodes: profile.nodes.map(scrubDesktopNode),
    startTime,
    endTime,
    samples: [...samples],
    timeDeltas: [...timeDeltas],
  };
};

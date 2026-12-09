import { availableParallelism, totalmem } from "node:os";
import {
  CrashReport,
  EXTERNAL_CRASH_FRAME,
  sanitizeProfileFunction,
  scrubCrashStack,
  type CrashStack,
} from "@polaris/telemetry/crash";
import { performanceClass, type PerformanceClass } from "@polaris/telemetry/performanceClass";
import type { TelemetryChannel } from "@polaris/telemetry/consent";
import { AppVersion, toUtcHour, type ErrorTag } from "@polaris/telemetry/schema";
import { Option, Schema } from "effect";
import { CRASH_MESSAGE_MAX } from "../../../shared/crash.ts";
import type { CrashEntry } from "../../crashes/index.ts";
import { desktopLocationResolver } from "./locations.ts";

export { EXTERNAL_CRASH_FRAME, MAX_CRASH_FRAMES } from "@polaris/telemetry/crash";

const SYNTHETIC_PROFILE_NAMES = new Set(["(root)", "(program)", "(idle)", "(garbage collector)"]);

const decodeVersion = Schema.decodeUnknownOption(AppVersion);

const decodeCrashReport = Schema.decodeUnknownSync(CrashReport, { onExcessProperty: "error" });

export const mapDesktopLocation = desktopLocationResolver(new URL(import.meta.url));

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
    frames:
      entry.process === "renderer"
        ? Array.from({ length: entry.externalFrames ?? 0 }, () => EXTERNAL_CRASH_FRAME)
        : scrubDesktopStack(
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

interface MutableDesktopNode {
  id: number;
  callFrame: ScrubbedDesktopCallFrame;
  hitCount?: number;
  children?: ReadonlyArray<number>;
}

const scrubDesktopNode = (node: typeof RawCpuNode.Type): ScrubbedDesktopCpuNode => {
  const { callFrame: raw } = node;

  const mapped = mapDesktopLocation(raw.url, {
    line: raw.lineNumber + 1,
    column: (raw.columnNumber ?? -1) + 1,
  });

  let callFrame: ScrubbedDesktopCallFrame;

  if (mapped !== null) {
    callFrame = {
      functionName: sanitizeProfileFunction(node.callFrame.functionName),
      scriptId: "0",
      url: `${mapped.package}/${mapped.file}`,
      lineNumber: mapped.line - 1,
      columnNumber: mapped.column - 1,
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

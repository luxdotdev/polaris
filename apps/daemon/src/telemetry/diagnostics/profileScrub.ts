/**
 * Scrubs V8 / Bun `.cpuprofile` payloads before compression and R2 upload (ADR 0142, ENG-1386).
 * Keeps Polaris package-relative locations and strips home paths, third-party URLs and free text.
 */
import type { CrashPackage } from "@polaris/telemetry";
import { Option, Schema } from "effect";
import { mapLocationToPackage, sanitizeFunctionName } from "./scrub.ts";

const MAX_POSITION = 10_000_000;

const SYNTHETIC_NAMES = new Set(["(root)", "(program)", "(idle)", "(garbage collector)"]);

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

export const RawCpuProfile = Schema.Struct({
  nodes: Schema.Array(RawCpuNode),
  startTime: Schema.Finite,
  endTime: Schema.Finite,
  samples: Schema.optionalKey(Schema.Array(Schema.Int)),
  timeDeltas: Schema.optionalKey(Schema.Array(Schema.Finite)),
});

export type RawCpuProfile = typeof RawCpuProfile.Type;

export const ScrubbedCallFrame = Schema.Struct({
  functionName: Schema.String,
  scriptId: Schema.String,
  url: Schema.String,
  lineNumber: Schema.Int,
  columnNumber: Schema.Int,
});

export const ScrubbedCpuNode = Schema.Struct({
  id: Schema.Int,
  callFrame: ScrubbedCallFrame,
  hitCount: Schema.optionalKey(Schema.Int),
  children: Schema.optionalKey(Schema.Array(Schema.Int)),
});

export const ScrubbedCpuProfile = Schema.Struct({
  nodes: Schema.Array(ScrubbedCpuNode),
  startTime: Schema.Finite,
  endTime: Schema.Finite,
  samples: Schema.Array(Schema.Int),
  timeDeltas: Schema.Array(Schema.Finite),
});

export type ScrubbedCpuProfile = typeof ScrubbedCpuProfile.Type;

const decodeRaw = Schema.decodeUnknownOption(RawCpuProfile);

const clampFrameNumber = (value: number | undefined): number => {
  if (value === undefined || !Number.isFinite(value) || value < 0) return -1;

  return Math.min(MAX_POSITION, Math.trunc(value));
};

const sanitizeProfileFn = (name: string): string => {
  if (name === "" || name === "(anonymous)" || SYNTHETIC_NAMES.has(name)) return name;
  const cleaned = sanitizeFunctionName(name);

  return cleaned === "<anonymous>" ? "(anonymous)" : cleaned;
};

interface MutableScrubbedNode {
  id: number;
  callFrame: typeof ScrubbedCallFrame.Type;
  hitCount?: number;
  children?: ReadonlyArray<number>;
}

const scrubNode = (
  node: typeof RawCpuNode.Type,
  defaultBundlePackage: CrashPackage
): typeof ScrubbedCpuNode.Type => {
  const { callFrame } = node;
  const mapped = mapLocationToPackage(callFrame.url, defaultBundlePackage);

  let nextFrame: typeof ScrubbedCallFrame.Type;

  if (mapped !== null) {
    nextFrame = {
      functionName: sanitizeProfileFn(callFrame.functionName),
      scriptId: "0",
      url: `${mapped.package}/${mapped.file}`,
      lineNumber: clampFrameNumber(callFrame.lineNumber),
      columnNumber: clampFrameNumber(callFrame.columnNumber),
    };
  } else if (callFrame.url === "" && SYNTHETIC_NAMES.has(callFrame.functionName)) {
    nextFrame = {
      functionName: callFrame.functionName,
      scriptId: "0",
      url: "",
      lineNumber: -1,
      columnNumber: -1,
    };
  } else {
    nextFrame = {
      functionName: "(external)",
      scriptId: "0",
      url: "",
      lineNumber: -1,
      columnNumber: -1,
    };
  }

  const out: MutableScrubbedNode = { id: node.id, callFrame: nextFrame };

  if (node.hitCount !== undefined && node.hitCount >= 0) out.hitCount = node.hitCount;

  if (node.children !== undefined) out.children = [...node.children];

  return out;
};

export interface ScrubProfileOptions {
  readonly defaultBundlePackage?: CrashPackage;
}

/**
 * Scrubs a raw `.cpuprofile` object, returning `null` if the payload is malformed.
 * Strips all extra fields (such as `deoptReason`), user paths, and third-party frame names.
 */
export const scrubCpuProfile = (
  raw: RawCpuProfile | Schema.Json,
  options?: ScrubProfileOptions
): ScrubbedCpuProfile | null => {
  const decoded = decodeRaw(raw);

  if (Option.isNone(decoded)) return null;

  const profile = decoded.value;
  const defaultPkg = options?.defaultBundlePackage ?? "@polaris/daemon";
  const startTime = Math.max(0, profile.startTime);
  const endTime = Math.max(startTime, profile.endTime);
  const samples = profile.samples ?? [];
  const timeDeltas = profile.timeDeltas ?? [];

  if (samples.length !== timeDeltas.length) return null;

  return {
    nodes: profile.nodes.map((node) => scrubNode(node, defaultPkg)),
    startTime,
    endTime,
    samples: [...samples],
    timeDeltas: [...timeDeltas],
  };
};

/**
 * Scrubs Desktop main-process and renderer stacks and `.cpuprofile` payloads into
 * package-relative Polaris locations without home paths or free text (ADR 0142, ENG-1386).
 */
import { availableParallelism, totalmem } from "node:os";
import {
  AppVersion,
  CrashFrame,
  CrashReport,
  performanceClass,
  toUtcHour,
  type CrashPackage,
  type ErrorTag,
  type PerformanceClass,
  type TelemetryChannel,
} from "@polaris/telemetry";
import { Option, Schema } from "effect";
import type { CrashEntry } from "../../crashes/index.ts";

export const MAX_CRASH_FRAMES = 64;

const MAX_POSITION = 10_000_000;

const SAFE_FILE_PATTERN = /^[A-Za-z0-9_./-]{1,200}$/;

const SAFE_FN_PATTERN = /^[A-Za-z0-9_$.<>]{1,120}$/;

const SYNTHETIC_PROFILE_NAMES = new Set(["(root)", "(program)", "(idle)", "(garbage collector)"]);

const WORKSPACE_PACKAGES = new Map<string, CrashPackage>([
  ["apps/accounts", "@polaris/accounts"],
  ["apps/daemon", "@polaris/daemon"],
  ["apps/desktop", "@polaris/desktop"],
  ["apps/gateway", "@polaris/gateway"],
  ["apps/mobile", "@polaris/mobile"],
  ["apps/relay", "@polaris/relay"],
  ["apps/site", "@polaris/site"],
  ["extensions/even-g2", "@polaris/even-g2"],
  ["packages/bench", "@polaris/bench"],
  ["packages/client", "@polaris/client"],
  ["packages/docs", "@polaris/docs"],
  ["packages/lint-config", "@polaris/lint-config"],
  ["packages/predict", "@polaris/predict"],
  ["packages/protocol", "@polaris/protocol"],
  ["packages/sdk", "@polaris/sdk"],
  ["packages/spec", "@polaris/spec"],
  ["packages/syntax-diff", "@polaris/syntax-diff"],
  ["packages/telemetry", "@polaris/telemetry"],
  ["packages/ui", "@polaris/ui"],
  ["packages/visualization", "@polaris/visualization"],
]);

const SCOPED_PACKAGES = new Map<string, CrashPackage>([
  ["accounts", "@polaris/accounts"],
  ["bench", "@polaris/bench"],
  ["client", "@polaris/client"],
  ["daemon", "@polaris/daemon"],
  ["desktop", "@polaris/desktop"],
  ["docs", "@polaris/docs"],
  ["even-g2", "@polaris/even-g2"],
  ["gateway", "@polaris/gateway"],
  ["lint-config", "@polaris/lint-config"],
  ["mobile", "@polaris/mobile"],
  ["predict", "@polaris/predict"],
  ["protocol", "@polaris/protocol"],
  ["relay", "@polaris/relay"],
  ["sdk", "@polaris/sdk"],
  ["site", "@polaris/site"],
  ["spec", "@polaris/spec"],
  ["syntax-diff", "@polaris/syntax-diff"],
  ["telemetry", "@polaris/telemetry"],
  ["tooling", "@polaris/tooling"],
  ["ui", "@polaris/ui"],
  ["visualization", "@polaris/visualization"],
]);

export const EXTERNAL_CRASH_FRAME: typeof CrashFrame.Type = {
  package: "external",
  file: "unknown",
  line: 0,
  column: 0,
  fn: "unknown",
};

export interface MappedLocation {
  readonly package: CrashPackage;
  readonly file: string;
}

interface FrameCoords {
  readonly location: string;
  readonly line: number;
  readonly column: number;
}

interface ParsedFrame extends FrameCoords {
  readonly fn: string;
}

const decodeVersion = Schema.decodeUnknownOption(AppVersion);

const decodeCrashReport = Schema.decodeUnknownSync(CrashReport, { onExcessProperty: "error" });

const clampPosition = (value: number): number => {
  if (!Number.isFinite(value) || value < 0) return 0;

  return Math.min(MAX_POSITION, Math.trunc(value));
};

export const cleanRelativeFile = (raw: string): string | null => {
  const trimmed = raw.replace(/^\.\/+/, "").replace(/^\/+/, "");

  if (trimmed.length === 0 || !SAFE_FILE_PATTERN.test(trimmed)) return null;

  if (trimmed.split("/").some((part) => part === "" || part === "." || part === "..")) return null;

  return trimmed;
};

const decodeFileUrl = (raw: string): string | null => {
  let path = raw.slice("file://".length);

  if (path.startsWith("localhost/")) path = path.slice("localhost".length);

  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }

  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
};

const relativeAfterMarker = (normalized: string, segment: string): string | null => {
  const slashMarker = `/${segment}/`;
  const idx = normalized.lastIndexOf(slashMarker);

  if (idx >= 0) return normalized.slice(idx + slashMarker.length);

  const leading = `${segment}/`;

  return normalized.startsWith(leading) ? normalized.slice(leading.length) : null;
};

const matchNodeModules = (normalized: string): MappedLocation | null => {
  const rest = relativeAfterMarker(normalized, "node_modules");

  if (rest === null) return null;

  const match = /^@polaris\/([a-z0-9-]+)\/(.+)$/.exec(rest);

  if (match === null) return null;

  const pkg = SCOPED_PACKAGES.get(match[1] ?? "");
  const file = pkg === undefined ? null : cleanRelativeFile(match[2] ?? "");

  return pkg === undefined || file === null ? null : { package: pkg, file };
};

const matchWorkspaceAnchor = (normalized: string): MappedLocation | null => {
  const anchor = /(?:^|\/)(apps|packages|extensions)\/([a-z0-9-]+)\//g;
  let found: MappedLocation | null = null;

  for (let match = anchor.exec(normalized); match !== null; match = anchor.exec(normalized)) {
    const pkg = WORKSPACE_PACKAGES.get(`${match[1]}/${match[2]}`);
    const rel = normalized.slice(match.index + match[0].length);
    const file = pkg === undefined ? null : cleanRelativeFile(rel);

    if (pkg !== undefined && file !== null) found = { package: pkg, file };
  }

  if (found !== null) return found;

  const toolingRel = relativeAfterMarker(normalized, "tooling");

  if (toolingRel !== null) {
    const file = cleanRelativeFile(toolingRel);

    if (file !== null) return { package: "@polaris/tooling", file };
  }

  return null;
};

/** Maps a raw file path or Electron URL to a Polaris package-relative location, or `null`. */
export const mapDesktopLocation = (rawLocation: string): MappedLocation | null => {
  const stripped = rawLocation.trim().replace(/[?#].*$/, "");

  if (stripped.length === 0) return null;

  if (stripped.startsWith("app://polaris/")) {
    const file = cleanRelativeFile(stripped.slice("app://polaris/".length));

    return file === null ? null : { package: "@polaris/desktop", file };
  }

  let path = stripped;

  if (path.startsWith("file://")) {
    const decoded = decodeFileUrl(path);

    if (decoded === null) return null;

    path = decoded;
  } else if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path) && !/^[A-Za-z]:[\\/]/.test(path)) {
    return null;
  }

  const normalized = path.replaceAll("\\", "/");

  if (normalized.includes("node_modules/")) return matchNodeModules(normalized);

  const asar = /(?:^|\/)resources\/app(?:\.asar)?\/(.+)$/i.exec(normalized);

  if (asar !== null) {
    const file = cleanRelativeFile(asar[1] ?? "");

    return file === null ? null : { package: "@polaris/desktop", file };
  }

  return matchWorkspaceAnchor(normalized);
};

export const sanitizeFunctionName = (raw: string): string => {
  let name = raw
    .trim()
    .replace(/\s+\[as\s+[^\]]+\]$/, "")
    .trim();

  while (/^(?:async|new|get|set)\s+/.test(name)) {
    name = name.replace(/^(?:async|new|get|set)\s+/, "").trim();
  }

  if (
    name.length === 0 ||
    name === "global code" ||
    name === "module code" ||
    name === "eval code"
  ) {
    return "<anonymous>";
  }

  return SAFE_FN_PATTERN.test(name) ? name : "<anonymous>";
};

const splitCoords = (raw: string): FrameCoords => {
  const withCol = /^(.*):(\d+):(\d+)$/.exec(raw);

  if (withCol !== null) {
    return {
      location: withCol[1] ?? "",
      line: clampPosition(Number(withCol[2])),
      column: clampPosition(Number(withCol[3])),
    };
  }

  const withLine = /^(.*):(\d+)$/.exec(raw);

  if (withLine !== null) {
    return {
      location: withLine[1] ?? "",
      line: clampPosition(Number(withLine[2])),
      column: 0,
    };
  }

  return { location: raw, line: 0, column: 0 };
};

const parseFrame = (trimmed: string): ParsedFrame | null => {
  if (trimmed.startsWith("at ")) {
    const body = trimmed.slice(3).trim();

    if (body.length === 0) return null;

    if (body.endsWith(")")) {
      const open = body.lastIndexOf(" (");

      if (open > 0) {
        return { fn: body.slice(0, open), ...splitCoords(body.slice(open + 2, -1).trim()) };
      }
    }

    return { fn: "", ...splitCoords(body) };
  }

  const at = trimmed.indexOf("@");

  if (at >= 0) {
    const target = trimmed.slice(at + 1).trim();

    if (target === "[native code]") {
      return { fn: trimmed.slice(0, at), location: "", line: 0, column: 0 };
    }

    if (/:\d+(?::\d+)?$/.test(target)) {
      return { fn: trimmed.slice(0, at), ...splitCoords(target) };
    }
  }

  return null;
};

/** Scrubs a Desktop main or renderer stack trace into at most 64 schema-valid `CrashFrame`s. */
export const scrubDesktopStack = (
  stack: string | null | undefined,
  maxFrames = MAX_CRASH_FRAMES
): ReadonlyArray<typeof CrashFrame.Type> => {
  if (stack === null || stack === undefined || stack.length === 0) return [];
  const limit = Math.min(MAX_CRASH_FRAMES, maxFrames);
  const frames: Array<typeof CrashFrame.Type> = [];

  for (const rawLine of stack.split(/\r?\n/)) {
    if (frames.length >= limit) break;
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) continue;
    const parsed = parseFrame(trimmed);

    if (parsed === null) continue;
    const mapped = mapDesktopLocation(parsed.location);

    if (mapped === null) {
      frames.push(EXTERNAL_CRASH_FRAME);
      continue;
    }

    frames.push({
      package: mapped.package,
      file: mapped.file,
      line: parsed.line,
      column: parsed.column,
      fn: sanitizeFunctionName(parsed.fn),
    });
  }

  return frames;
};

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
    frames: scrubDesktopStack(stack),
  });
};

export interface MainCrashInput {
  readonly tag: ErrorTag;
  readonly stack?: string | null;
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

const sanitizeProfileFn = (name: string): string => {
  if (name === "" || name === "(anonymous)" || SYNTHETIC_PROFILE_NAMES.has(name)) return name;
  const cleaned = sanitizeFunctionName(name);

  return cleaned === "<anonymous>" ? "(anonymous)" : cleaned;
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
      functionName: sanitizeProfileFn(node.callFrame.functionName),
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

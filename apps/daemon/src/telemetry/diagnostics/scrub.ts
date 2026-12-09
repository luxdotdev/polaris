/**
 * Scrubs JavaScript stack traces into I1's strict `CrashReport` schema (ADR 0142, ENG-1386).
 * Removes all error messages, user home paths, query strings and third-party frame details.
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
  type ProcessKind,
  type TelemetryChannel,
} from "@polaris/telemetry";
import { Option, Schema } from "effect";

export const MAX_CRASH_FRAMES = 64;

const MAX_POSITION = 10_000_000;

const SAFE_FILE_PATTERN = /^[A-Za-z0-9_./-]{1,200}$/;

const SAFE_FN_PATTERN = /^[A-Za-z0-9_$.<>]{1,120}$/;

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

/** Validates a package-relative path with no leading slash, traversal or disallowed characters. */
export const cleanRelativeFile = (raw: string): string | null => {
  const trimmed = raw.replace(/^\.\/+/, "").replace(/^\/+/, "");

  if (trimmed.length === 0 || !SAFE_FILE_PATTERN.test(trimmed)) return null;
  const parts = trimmed.split("/");

  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;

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

  const scriptsRel = relativeAfterMarker(normalized, "scripts");

  if (scriptsRel !== null) {
    const file = cleanRelativeFile(`scripts/${scriptsRel}`);

    if (file !== null) return { package: "polaris", file };
  }

  return null;
};

const matchPackagedOrVirtual = (
  normalized: string,
  defaultBundlePackage: CrashPackage
): MappedLocation | null => {
  const asar = /(?:^|\/)resources\/app(?:\.asar)?\/(.+)$/i.exec(normalized);

  if (asar !== null) {
    const file = cleanRelativeFile(asar[1] ?? "");

    return file === null ? null : { package: "@polaris/desktop", file };
  }

  const bunfs = /^(?:[A-Za-z]:)?\/(?:\$bunfs|~BUN)\/root\/(.+)$/i.exec(normalized);

  if (bunfs !== null) {
    const inner = bunfs[1] ?? "";
    const workspace = matchWorkspaceAnchor(inner);

    if (workspace !== null) return workspace;

    const file = cleanRelativeFile(inner);

    return file === null ? null : { package: defaultBundlePackage, file };
  }

  return null;
};

/** Maps a raw file path or URL to a Polaris package-relative location, or `null` for external code. */
export const mapLocationToPackage = (
  rawLocation: string,
  defaultBundlePackage: CrashPackage = "@polaris/daemon"
): MappedLocation | null => {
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

  return (
    matchPackagedOrVirtual(normalized, defaultBundlePackage) ?? matchWorkspaceAnchor(normalized)
  );
};

/** Sanitizes a JS function identifier to the closed character set, or `<anonymous>`. */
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

const parseV8Frame = (trimmed: string): ParsedFrame | null => {
  if (!trimmed.startsWith("at ")) return null;
  const body = trimmed.slice(3).trim();

  if (body.length === 0) return null;

  if (body.endsWith(")")) {
    const open = body.lastIndexOf(" (");

    if (open > 0) {
      const coords = splitCoords(body.slice(open + 2, -1).trim());

      return { fn: body.slice(0, open), ...coords };
    }
  }

  return { fn: "", ...splitCoords(body) };
};

const parseJscFrame = (trimmed: string): ParsedFrame | null => {
  if (trimmed === "[native code]" || trimmed === "native code") {
    return { fn: "", location: "", line: 0, column: 0 };
  }

  const at = trimmed.indexOf("@");

  if (at < 0) return null;
  const target = trimmed.slice(at + 1).trim();

  if (target === "[native code]") {
    return { fn: trimmed.slice(0, at), location: "", line: 0, column: 0 };
  }

  if (!/:\d+(?::\d+)?$/.test(target)) return null;

  return { fn: trimmed.slice(0, at), ...splitCoords(target) };
};

export interface ScrubStackOptions {
  readonly defaultBundlePackage?: CrashPackage;
  readonly maxFrames?: number;
}

/** Parses and scrubs a JS stack trace into at most 64 schema-valid `CrashFrame`s. */
export const scrubStack = (
  stack: string | null | undefined,
  options?: ScrubStackOptions
): ReadonlyArray<typeof CrashFrame.Type> => {
  if (stack === null || stack === undefined || stack.length === 0) return [];
  const defaultPkg = options?.defaultBundlePackage ?? "@polaris/daemon";
  const limit = Math.min(MAX_CRASH_FRAMES, options?.maxFrames ?? MAX_CRASH_FRAMES);
  const frames: Array<typeof CrashFrame.Type> = [];

  for (const rawLine of stack.split(/\r?\n/)) {
    if (frames.length >= limit) break;
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) continue;
    const parsed = parseV8Frame(trimmed) ?? parseJscFrame(trimmed);

    if (parsed === null) continue;
    const mapped = mapLocationToPackage(parsed.location, defaultPkg);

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
  readonly stack?: string | null;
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

  const defaultBundlePackage: CrashPackage =
    input.processKind === "client" ? "@polaris/desktop" : "@polaris/daemon";

  const frames = scrubStack(input.stack, { defaultBundlePackage });

  return decodeCrashReport({
    tag: input.tag,
    processKind: input.processKind,
    appVersion: version.value,
    channel: input.channel,
    performanceClass: input.performanceClass ?? currentPerformanceClass(),
    hour: toUtcHour(input.nowMs),
    frames,
  });
};

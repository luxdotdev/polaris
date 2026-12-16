/**
 * Crash Signature (CONTEXT.md, ADR 0145, ENG-1674):
 * Pure fingerprint over Polaris's own stack frames only, independent of Host, home directory,
 * user name, line/column numbers, memory addresses and third-party frames.
 */
import { sha3_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, concatBytes } from "@noble/hashes/utils.js";
import { isCrashFile, type CrashFrame } from "@polaris/telemetry/crash";
import { Schema } from "effect";
import { CRASH_SIGNATURE_MAX_FRAMES } from "./constants.ts";

const CRASH_SIGNATURE_DOMAIN = new TextEncoder().encode("polaris.feedback.crash-signature.v1\0");

const encoder = new TextEncoder();

/** 128-bit lowercase hex fingerprint of a crash stack in Polaris's own code. */
export const CrashSignature = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/)).pipe(
  Schema.brand("CrashSignature")
);

export type CrashSignature = typeof CrashSignature.Type;

/** Closed set of Polaris workspace packages eligible to contribute to a Crash Signature. */
export const POLARIS_CRASH_PACKAGES = [
  "@polaris/accounts",
  "@polaris/bench",
  "@polaris/client",
  "@polaris/command-completion",
  "@polaris/daemon",
  "@polaris/desktop",
  "@polaris/docs",
  "@polaris/even-g2",
  "@polaris/feedback",
  "@polaris/gateway",
  "@polaris/lint-config",
  "@polaris/mobile",
  "@polaris/predict",
  "@polaris/protocol",
  "@polaris/raycast",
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
] as const;

const POLARIS_PACKAGE_SET = new Set<string>(POLARIS_CRASH_PACKAGES);

export const NormalizedCrashFrame = Schema.Struct({
  package: Schema.Literals(POLARIS_CRASH_PACKAGES),
  file: Schema.String.check(Schema.makeFilter(isCrashFile)),
  fn: Schema.String.check(
    Schema.isPattern(/^[A-Za-z_$][A-Za-z0-9_$]{0,119}(?:\.[A-Za-z_$][A-Za-z0-9_$]{0,119})?$/)
  ),
});

export type NormalizedCrashFrame = typeof NormalizedCrashFrame.Type;

/** Minimal frame shape accepted by `crashSignatureFromFrames` (matches `@polaris/telemetry`'s `CrashFrame`). */
export type CrashSignatureFrameInput = Pick<typeof CrashFrame.Type, "package" | "file" | "fn">;

const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]{0,119}(?:\.[A-Za-z_$][A-Za-z0-9_$]{0,119})?$/;

const ANONYMOUS_NAMES = new Set(["", "anonymous", "<anonymous>", "(anonymous)", "?", "eval"]);

const normalizeFunctionName = (raw: string): string => {
  const cleaned = raw
    .trim()
    .replace(/\s+\[as [^\]]+\]$/, "")
    .replace(/\b0x[0-9a-fA-F]+\b/g, "")
    .replace(/^(?:async\s+|new\s+|get\s+|set\s+|bound\s+)+/, "")
    .replace(/^(?:Object|Module|exports)\./, "")
    .trim();

  if (ANONYMOUS_NAMES.has(cleaned)) return "anonymous";

  return IDENTIFIER_PATTERN.test(cleaned) ? cleaned : "anonymous";
};

const stripBundleHash = (file: string): string => {
  if (!file.startsWith("out/")) return file;

  return file.replace(/-(?=[A-Za-z0-9_]*[0-9A-Z])[A-Za-z0-9_]{6,16}(\.(?:[cm]?js|tsx?))$/, "$1");
};

const isThirdPartyLocation = (location: string): boolean => {
  const lower = location.toLowerCase();

  return (
    location === "" ||
    lower.includes("/node_modules/") ||
    lower.startsWith("node_modules/") ||
    lower.includes("/.bun/install/cache/") ||
    lower.includes("/.pnpm/") ||
    lower.startsWith("node:") ||
    lower.startsWith("bun:") ||
    lower.startsWith("internal/") ||
    lower === "<anonymous>" ||
    lower === "native" ||
    lower === "[native code]"
  );
};

const cleanLocation = (raw: string): string => {
  let loc = raw.trim().replace(/^address at\s+/, "");

  // Strip optional memory offset suffix and trailing :line or :line:col coordinates.
  loc = loc.replace(/\s*\+\s*(?:0x)?[0-9a-fA-F]+$/, "").replace(/:\d+(?::\d+)?$/, "");
  loc = loc.replace(/[?#].*$/, "").replaceAll("\\", "/");
  loc = loc.replace(
    /^(?:file:\/\/|app:\/\/-|https?:\/\/[^/]+|webpack:\/\/[^/]*|vite:\/\/[^/]*)/i,
    ""
  );
  loc = loc.replace(/^\/?(?:[A-Za-z]:)?\/(?:\$bunfs|~BUN)\/root\//, "");

  return loc;
};

interface PolarisLocation {
  readonly package: (typeof POLARIS_CRASH_PACKAGES)[number];
  readonly file: string;
}

const toPolarisPackage = (candidate: string): (typeof POLARIS_CRASH_PACKAGES)[number] | null => {
  if (!POLARIS_PACKAGE_SET.has(candidate)) return null;

  // SAFETY: `POLARIS_PACKAGE_SET` contains the exact elements of `POLARIS_CRASH_PACKAGES`.
  return candidate as (typeof POLARIS_CRASH_PACKAGES)[number];
};

const extractPolarisLocation = (rawLocation: string): PolarisLocation | null => {
  const loc = cleanLocation(rawLocation);

  if (isThirdPartyLocation(loc)) return null;

  const monorepo = /(?:^|\/)(?:apps|packages|extensions)\/([a-z0-9-]+)\/((?:src|out)\/.+)$/.exec(
    loc
  );

  if (monorepo?.[1] !== undefined && monorepo[2] !== undefined) {
    const pkg = toPolarisPackage(`@polaris/${monorepo[1]}`);
    const file = stripBundleHash(monorepo[2]);

    return pkg !== null && isCrashFile(file) ? { package: pkg, file } : null;
  }

  const scoped = /(?:^|\/)(@polaris\/[a-z0-9-]+)\/((?:src|out)\/.+)$/.exec(loc);

  if (scoped?.[1] !== undefined && scoped[2] !== undefined) {
    const pkg = toPolarisPackage(scoped[1]);
    const file = stripBundleHash(scoped[2]);

    return pkg !== null && isCrashFile(file) ? { package: pkg, file } : null;
  }

  const asar = /(?:^|\/)app\.asar\/(out\/.+)$/.exec(loc);
  const desktopOut = asar?.[1] ?? /^\/?(out\/(?:main|preload|renderer)\/.+)$/.exec(loc)?.[1];

  if (desktopOut !== undefined) {
    const file = stripBundleHash(desktopOut);

    return isCrashFile(file) ? { package: "@polaris/desktop", file } : null;
  }

  return null;
};

interface RawStackFrame {
  readonly fn: string;
  readonly location: string;
}

const parseV8Frame = (body: string): RawStackFrame => {
  if (body.endsWith(")")) {
    const open = body.lastIndexOf(" (");

    if (open >= 0) {
      return { fn: body.slice(0, open), location: body.slice(open + 2, -1) };
    }
  }

  return { fn: "", location: body };
};

const parseStackLine = (line: string): RawStackFrame | null => {
  const trimmed = line.trim();

  if (trimmed === "") return null;

  if (trimmed.startsWith("at ")) return parseV8Frame(trimmed.slice(3).trim());

  const atIndex = trimmed.indexOf("@");

  if (atIndex >= 0 && !trimmed.startsWith("@polaris/")) {
    const fn = trimmed.slice(0, atIndex);
    const location = trimmed.slice(atIndex + 1);

    if (
      fn.length <= 160 &&
      !fn.includes(": ") &&
      (location.includes("/") || location.includes("\\") || /:\d+/.test(location))
    ) {
      return { fn, location };
    }
  }

  return null;
};

const normalizeAndDedupe = (
  frames: ReadonlyArray<NormalizedCrashFrame>
): ReadonlyArray<NormalizedCrashFrame> => {
  const out: Array<NormalizedCrashFrame> = [];

  for (const frame of frames) {
    const prev = out[out.length - 1];

    if (
      prev !== undefined &&
      prev.package === frame.package &&
      prev.file === frame.file &&
      prev.fn === frame.fn
    ) {
      continue;
    }

    out.push(frame);

    if (out.length >= CRASH_SIGNATURE_MAX_FRAMES) break;
  }

  return out;
};

/** Extracts normalized Polaris-only frames from a raw V8, Bun, Electron or JSC/Hermes stack. */
export const extractPolarisFrames = (stack: string): ReadonlyArray<NormalizedCrashFrame> => {
  const frames: Array<NormalizedCrashFrame> = [];

  for (const line of stack.split(/\r?\n/)) {
    const parsed = parseStackLine(line);

    if (parsed === null) continue;
    const location = extractPolarisLocation(parsed.location);

    if (location === null) continue;

    frames.push({
      package: location.package,
      file: location.file,
      fn: normalizeFunctionName(parsed.fn),
    });
  }

  return normalizeAndDedupe(frames);
};

const hashNormalizedFrames = (
  frames: ReadonlyArray<NormalizedCrashFrame>
): CrashSignature | null => {
  if (frames.length === 0) return null;

  const payload = encoder.encode(
    JSON.stringify(frames.map((frame) => [frame.package, frame.file, frame.fn]))
  );

  return CrashSignature.make(
    bytesToHex(sha3_256(concatBytes(CRASH_SIGNATURE_DOMAIN, payload)).subarray(0, 16))
  );
};

/**
 * Computes a stable Crash Signature from scrubbed frames (such as `@polaris/telemetry`'s
 * `CrashReport.frames`). External frames, line/column numbers and consecutive recursion are stripped.
 */
export const crashSignatureFromFrames = (
  frames: ReadonlyArray<CrashSignatureFrameInput>
): CrashSignature | null => {
  const normalized: Array<NormalizedCrashFrame> = [];

  for (const frame of frames) {
    const pkg = toPolarisPackage(frame.package);

    if (pkg === null) continue;
    const file = stripBundleHash(frame.file);

    if (!isCrashFile(file)) continue;

    normalized.push({
      package: pkg,
      file,
      fn: normalizeFunctionName(frame.fn),
    });
  }

  return hashNormalizedFrames(normalizeAndDedupe(normalized));
};

/**
 * Computes a stable Crash Signature directly from a raw stack trace string, or `null` when the
 * stack contains no recognizable Polaris frames.
 */
export const crashSignatureFromStack = (stack: string): CrashSignature | null =>
  hashNormalizedFrames(extractPolarisFrames(stack));

/** Formats a Crash Signature for UI copy (`7F3A·C21E`, DESIGN.md F3 crash prompt). */
export const formatCrashSignature = (signature: CrashSignature): string =>
  `${signature.slice(0, 4).toUpperCase()}·${signature.slice(4, 8).toUpperCase()}`;

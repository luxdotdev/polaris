import { Option, Schema } from "effect";

export const CrashPackage = Schema.Literals([
  "@polaris/accounts",
  "@polaris/bench",
  "@polaris/client",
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

export interface CrashLocation {
  readonly package: CrashPackage;
  readonly file: string;
}

const crashFile =
  /^(?:src|out)\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\.[cm]?[jt]sx?$/;

/** Released builds' longest source path is 78 characters. */
const MAX_CRASH_FILE_LENGTH = 120;

const forbiddenSegments = new Set(["home", "user", "users", "node_modules"]);

export const isCrashFile = (file: string): boolean =>
  file.length <= MAX_CRASH_FILE_LENGTH &&
  crashFile.test(file) &&
  !file
    .toLowerCase()
    .split("/")
    .some((part) => forbiddenSegments.has(part));

const decodePackage = Schema.decodeUnknownOption(CrashPackage);

export const crashSourceLocation = (repoPath: string): CrashLocation | null => {
  const match = /^(?:apps\/(daemon|desktop)|packages\/([a-z0-9-]+))\/(src\/.+)$/.exec(repoPath);
  const file = match?.[3];

  if (file === undefined || !isCrashFile(file)) return null;
  const pkg = decodePackage(`@polaris/${match?.[1] ?? match?.[2]}`);

  return Option.isNone(pkg) ? null : { package: pkg.value, file };
};

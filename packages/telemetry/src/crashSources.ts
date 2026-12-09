import { Option, Schema } from "effect";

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

export interface CrashLocation {
  readonly package: CrashPackage;
  readonly file: string;
}

const sourceFile =
  /^src\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\.[cm]?[jt]sx?$/;

export const isCrashSourceFile = (file: string): boolean =>
  file.length <= 240 && sourceFile.test(file) && !file.split("/").includes("node_modules");

const decodePackage = Schema.decodeUnknownOption(CrashPackage);

export const crashSourceLocation = (repoPath: string): CrashLocation | null => {
  const match = /^(?:apps\/(daemon|desktop)|packages\/([a-z0-9-]+))\/(src\/.+)$/.exec(repoPath);
  const file = match?.[3];

  if (file === undefined || !isCrashSourceFile(file)) return null;
  const pkg = decodePackage(`@polaris/${match?.[1] ?? match?.[2]}`);

  return Option.isNone(pkg) ? null : { package: pkg.value, file };
};

export const crashLocationKey = ({ package: pkg, file }: CrashLocation): string => `${pkg}/${file}`;

export const crashSourceMembership = (sources: ReadonlyArray<string>): ReadonlySet<string> => {
  const files = new Set<string>();

  for (const path of sources) {
    const location = crashSourceLocation(path);

    if (location !== null) files.add(crashLocationKey(location));
  }

  return files;
};

const CrashSource = Schema.String.check(
  Schema.makeFilter((path) => crashSourceLocation(path) !== null)
);

export const ReleasedCrashSources = Schema.Struct({
  daemon: Schema.Array(CrashSource).check(Schema.isMaxLength(10_000)),
  client: Schema.Array(CrashSource).check(Schema.isMaxLength(10_000)),
});

export const CRASH_SOURCES_ASSET = "polaris-diagnostics-sources.json";

export const WINDOWS_CRASH_SOURCES_ASSET = "polaris-diagnostics-sources-windows.json";

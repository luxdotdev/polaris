import { Schema } from "effect";
import { TelemetryChannel } from "./consent.ts";
import { InstallationIdentityPublic, ReportSignatures } from "./identity/wire.ts";
import { PerformanceClass } from "./performanceClass.ts";
import { AppVersion, ErrorTag, ProcessKind, UtcHour } from "./schema.ts";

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

const Position = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000_000 }));

const PackageFile = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_./-]{1,200}$/),
  Schema.makeFilter((path) =>
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  )
);

export const CrashFrame = Schema.Struct({
  package: CrashPackage,
  file: PackageFile,
  line: Position,
  column: Position,
  fn: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_$.<>]{1,120}$/)),
}).check(
  Schema.makeFilter(
    (frame) =>
      frame.package !== "external" ||
      (frame.file === "unknown" && frame.line === 0 && frame.column === 0 && frame.fn === "unknown")
  )
);

export const CrashReport = Schema.Struct({
  tag: ErrorTag,
  processKind: ProcessKind,
  appVersion: AppVersion,
  channel: TelemetryChannel,
  performanceClass: PerformanceClass,
  hour: UtcHour,
  frames: Schema.Array(CrashFrame).check(Schema.isMaxLength(64)),
});

export type CrashReport = typeof CrashReport.Type;

export const SignedCrashReport = Schema.Struct({
  identity: InstallationIdentityPublic,
  report: CrashReport,
  signatures: ReportSignatures,
});

export const crashSigningBytes = (report: CrashReport) =>
  new TextEncoder().encode(
    JSON.stringify([
      "polaris.telemetry.crash.v1",
      report.tag,
      report.processKind,
      report.appVersion,
      report.channel,
      report.performanceClass,
      report.hour,
      report.frames.map((frame) => [frame.package, frame.file, frame.line, frame.column, frame.fn]),
    ])
  );

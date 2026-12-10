import type { TelemetryChannel } from "@polaris/telemetry/consent";
import type {
  AppVersion,
  HourlyTelemetryReport,
  TelemetryEnvironment,
  UtcHour,
} from "@polaris/telemetry/schema";

export type ClientReportDraft = Omit<HourlyTelemetryReport, "installationId">;

export interface ReportFacts {
  readonly channel: TelemetryChannel;
  readonly appVersion: AppVersion;
  readonly environment: Omit<TelemetryEnvironment, "hostCountBucket">;
}

export const emptyClientDraft = (hour: UtcHour, facts: ReportFacts): ClientReportDraft => ({
  kind: "hourly",
  processKind: "client",
  schemaVersion: 1,
  origin: "live",
  ...facts,
  hour,
  histograms: {},
  usage: [],
  features: [],
  onboarding: [],
  errors: [],
});

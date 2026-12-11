/**
 * Product Telemetry backfill (`polaris telemetry seed`, ADR 0142, ENG-1393).
 */
export {
  runTelemetryCommand,
  TELEMETRY_USAGE,
  type TelemetryCliIO,
  type TelemetrySeedOverrides,
} from "./cli.ts";

export {
  formatDryRunOutput,
  formatSendOutput,
  summarizeSeedReports,
  type HourSummary,
  type ModelTotals,
  type SeedSummary,
} from "./format.ts";

export { seedLedger, type SeedLedger } from "./ledger.ts";

export { parseSeedArgs, parseSeedDate, SeedUsageError, type ParsedSeedArgs } from "./parseDate.ts";

export {
  printSeedInstallationId,
  seedTelemetry,
  seedTelemetryDir,
  type PrintSeedIdOptions,
  type PrintSeedIdResult,
  type SeedTelemetryOptions,
  type SeedTelemetryResult,
} from "./seed.ts";

export { sendSeedReports, type SeedSendOptions, type SeedSendResult } from "./send.ts";

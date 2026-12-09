/**
 * CLI handler for `polaris telemetry seed --since <date> [--dry-run]` (ADR 0142, ENG-1393).
 */
import { resolve } from "node:path";
import { formatDryRunOutput, formatSendOutput } from "./format.ts";
import { parseSeedArgs, SeedUsageError, type ParsedSeedArgs } from "./parseDate.ts";
import { seedTelemetry, type SeedTelemetryOptions, type SeedTelemetryResult } from "./seed.ts";

export interface TelemetryCliIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

const defaultIO: TelemetryCliIO = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

export const TELEMETRY_USAGE = [
  "usage: polaris telemetry seed --since <date> [options]",
  "",
  "Backfill hourly Product Telemetry Reports (origin: seed) strictly read-only from this Host's Daemon stores.",
  "",
  "Options:",
  "  --since <date>      Start UTC date or ISO-8601 timestamp (required, e.g. 2026-12-01)",
  "  --until <date>      Exclusive upper UTC date or timestamp (default: current completed UTC hour)",
  "  --dry-run           Print Report summaries without sending or modifying local files",
  "  --json              Emit machine-readable JSON output",
  "  --home <dir>        Override Polaris home directory (default: ~/.polaris)",
  "  --state-db <path>   Override path to state.sqlite (opened read-only)",
  "  --usage-db <path>   Override path to usage.sqlite (opened read-only)",
  "  --no-usage          Skip reading usage.sqlite token overlays",
  "  --help, -h          Show this help",
].join("\n");

export type TelemetrySeedOverrides = Partial<
  Pick<
    SeedTelemetryOptions,
    | "env"
    | "now"
    | "request"
    | "reportUrl"
    | "registrationUrl"
    | "version"
    | "channel"
    | "maxRetries"
    | "sleep"
  >
>;

interface MutableSeedOptions extends TelemetrySeedOverrides {
  sinceHour: NonNullable<ParsedSeedArgs["sinceHour"]>;
  dryRun: boolean;
  untilHour?: NonNullable<ParsedSeedArgs["untilHour"]>;
  home?: string;
  stateDbPath?: string;
  usageDbPath?: string | null;
}

const buildSeedOptions = (
  parsed: ParsedSeedArgs,
  overrides: TelemetrySeedOverrides
): SeedTelemetryOptions => {
  const opts: MutableSeedOptions = {
    ...overrides,
    sinceHour: parsed.sinceHour!,
    dryRun: parsed.dryRun,
  };

  if (parsed.untilHour !== null) opts.untilHour = parsed.untilHour;

  if (parsed.home !== null) opts.home = resolve(parsed.home);

  if (parsed.stateDbPath !== null) opts.stateDbPath = resolve(parsed.stateDbPath);

  if (parsed.noUsage) opts.usageDbPath = null;
  else if (parsed.usageDbPath !== null) opts.usageDbPath = resolve(parsed.usageDbPath);

  return opts;
};

const renderSeedResult = (
  result: SeedTelemetryResult,
  json: boolean,
  io: TelemetryCliIO
): number => {
  switch (result.status) {
    case "blocked":
    case "invalid-environment":
      io.err(result.message);

      return 1;
    case "not-found":
      io.err(result.message);

      return 3;
    case "dry-run":
      io.out(
        json
          ? JSON.stringify({
              dryRun: true,
              sinceHour: result.sinceHour,
              untilHour: result.untilHour,
              installationId: result.installationId,
              elapsedMs: result.elapsedMs,
              summary: result.summary,
              reports: result.reports,
            })
          : formatDryRunOutput(result)
      );

      return 0;
    case "completed":
      io.out(
        json
          ? JSON.stringify({
              dryRun: false,
              ok: result.ok,
              sinceHour: result.sinceHour,
              untilHour: result.untilHour,
              installationId: result.installationId,
              elapsedMs: result.elapsedMs,
              summary: result.summary,
              sent: result.sent,
              skipped: result.skipped,
              conflicts: result.conflicts,
              rejected: result.rejected,
              implausible: result.implausible,
              failed: result.failed,
              error: result.error,
            })
          : formatSendOutput(result)
      );

      return result.ok ? 0 : 1;
  }
};

/** Runs `polaris telemetry ...` subcommands and returns the process exit code. */
export const runTelemetryCommand = async (
  args: ReadonlyArray<string>,
  io: TelemetryCliIO = defaultIO,
  overrides: TelemetrySeedOverrides = {}
): Promise<number> => {
  const [subcommand, ...rest] = args;

  if (subcommand === undefined || subcommand === "--help" || subcommand === "-h") {
    io.out(TELEMETRY_USAGE);

    return subcommand === undefined ? 2 : 0;
  }

  if (subcommand !== "seed") {
    io.err(`Unknown telemetry subcommand: ${subcommand}\n${TELEMETRY_USAGE}`);

    return 2;
  }

  let parsed: ParsedSeedArgs;

  try {
    parsed = parseSeedArgs(rest);
  } catch (error) {
    io.err(error instanceof SeedUsageError ? error.message : String(error));
    io.err(TELEMETRY_USAGE);

    return 2;
  }

  if (parsed.help || parsed.sinceHour === null) {
    io.out(TELEMETRY_USAGE);

    return 0;
  }

  if (parsed.untilHour !== null && parsed.untilHour <= parsed.sinceHour) {
    io.err(`--until (${parsed.untilHour}) must be after --since (${parsed.sinceHour}).`);

    return 2;
  }

  try {
    const result = await seedTelemetry(buildSeedOptions(parsed, overrides));

    return renderSeedResult(result, parsed.json, io);
  } catch (error) {
    io.err(`polaris telemetry seed: ${String(error)}`);

    return 1;
  }
};

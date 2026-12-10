/**
 * Argument and UTC date parsing for `polaris telemetry seed` (ENG-1393).
 */
import { toUtcHour, type UtcHour } from "@polaris/telemetry/report";

export class SeedUsageError extends Error {}

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const ISO_WITH_TZ_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Parses `YYYY-MM-DD` (UTC midnight) or an ISO-8601 timestamp with timezone into a `UtcHour`. */
export const parseSeedDate = (raw: string, flagName = "--since"): UtcHour => {
  const value = raw.trim();
  const dateOnly = DATE_ONLY_PATTERN.exec(value);

  if (dateOnly !== null) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const ms = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
    const check = new Date(ms);

    if (
      !Number.isFinite(ms) ||
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      throw new SeedUsageError(`Invalid calendar date for ${flagName}: "${raw}".`);
    }

    return toUtcHour(ms);
  }

  if (ISO_WITH_TZ_PATTERN.test(value)) {
    const ms = Date.parse(value);

    if (Number.isFinite(ms)) return toUtcHour(ms);
  }

  throw new SeedUsageError(
    `Invalid ${flagName} value "${raw}". Use YYYY-MM-DD or an ISO-8601 timestamp with timezone (e.g. 2026-12-01 or 2026-12-01T00:00:00Z).`
  );
};

export interface ParsedSeedArgs {
  readonly help: boolean;
  readonly printId: boolean;
  readonly sinceHour: UtcHour | null;
  readonly untilHour: UtcHour | null;
  readonly dryRun: boolean;
  readonly json: boolean;
  readonly home: string | null;
  readonly stateDbPath: string | null;
  readonly usageDbPath: string | null;
  readonly noUsage: boolean;
}

const VALUE_FLAGS = new Set(["since", "until", "home", "state-db", "usage-db"]);

interface OptionValue {
  readonly name: string;
  readonly value: string;
  readonly next: number;
}

const readOptionValue = (args: ReadonlyArray<string>, index: number): OptionValue => {
  const raw = args[index]!;
  const eq = raw.indexOf("=");
  const name = eq >= 0 ? raw.slice(2, eq) : raw.slice(2);

  if (!VALUE_FLAGS.has(name)) throw new SeedUsageError(`Unknown flag --${name}.`);

  if (eq >= 0) return { name, value: raw.slice(eq + 1), next: index };
  const value = args[index + 1];

  if (value === undefined || value.startsWith("--")) {
    throw new SeedUsageError(`${raw} requires a value.`);
  }

  return { name, value, next: index + 1 };
};

interface MutableSeedArgs {
  help: boolean;
  printId: boolean;
  sinceHour: UtcHour | null;
  untilHour: UtcHour | null;
  dryRun: boolean;
  json: boolean;
  home: string | null;
  stateDbPath: string | null;
  usageDbPath: string | null;
  noUsage: boolean;
}

const applyValueFlag = (state: MutableSeedArgs, name: string, value: string): void => {
  switch (name) {
    case "since":
      state.sinceHour = parseSeedDate(value, "--since");

      return;
    case "until":
      state.untilHour = parseSeedDate(value, "--until");

      return;
    case "home":
      state.home = value;

      return;
    case "state-db":
      state.stateDbPath = value;

      return;
    case "usage-db":
      state.usageDbPath = value;

      return;
    default:
      throw new SeedUsageError(`Unknown flag --${name}.`);
  }
};

const applyBooleanFlag = (state: MutableSeedArgs, arg: string): boolean => {
  switch (arg) {
    case "--help":
    case "-h":
      state.help = true;

      return true;
    case "--print-id":
      state.printId = true;

      return true;
    case "--dry-run":
      state.dryRun = true;

      return true;
    case "--json":
      state.json = true;

      return true;
    case "--no-usage":
      state.noUsage = true;

      return true;
    default:
      return false;
  }
};

/** Parses CLI flags for `polaris telemetry seed`. */
export const parseSeedArgs = (args: ReadonlyArray<string>): ParsedSeedArgs => {
  const state: MutableSeedArgs = {
    help: false,
    printId: false,
    sinceHour: null,
    untilHour: null,
    dryRun: false,
    json: false,
    home: null,
    stateDbPath: null,
    usageDbPath: null,
    noUsage: false,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;

    if (applyBooleanFlag(state, arg)) continue;

    if (!arg.startsWith("--")) {
      throw new SeedUsageError(`Unexpected argument: ${arg}`);
    }

    const option = readOptionValue(args, i);
    applyValueFlag(state, option.name, option.value);
    i = option.next;
  }

  if (!state.help && !state.printId && state.sinceHour === null) {
    throw new SeedUsageError("--since <date> is required.");
  }

  if (state.usageDbPath !== null && state.noUsage) {
    throw new SeedUsageError("Cannot combine --usage-db with --no-usage.");
  }

  return state;
};

/** The tools' inputs (README: Tools): the dashboards' filters, but a bad value is refused, never defaulted. */
import {
  AppVersion,
  PERFORMANCE_CLASSES,
  PerformanceClass,
  SESSION_START_KINDS,
  SessionStartKind,
} from "@polaris/telemetry";
import { Option, Schema } from "effect";
import {
  CHANNEL_CHOICES,
  ORIGIN_CHOICES,
  RANGE_CHOICES,
  type DashboardFilters,
} from "../../../../(internal)/telemetry/_lib/filters";

export const VIEWS = ["latency", "budgets", "tokens", "adoption", "onboarding", "crashes"] as const;

export type View = (typeof VIEWS)[number];

const BY = ["model", "harness", "performanceClass", "channel", "day"] as const;

export type By = (typeof BY)[number];

const MEASURES = ["outputTokens", "turns"] as const;

/** The breakdowns each view has, its default first. */
export const VIEW_BY = {
  latency: ["model", "harness", "performanceClass", "channel"],
  budgets: ["performanceClass", "day"],
  tokens: ["model", "day"],
  adoption: [],
  onboarding: [],
  crashes: ["channel", "day"],
} as const satisfies Record<View, ReadonlyArray<By>>;

const described = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const shared = {
  days: described(Schema.Literals(RANGE_CHOICES), "Window in days, ending now. Default 30."),
  origin: described(
    Schema.Literals(ORIGIN_CHOICES),
    "live (default) for real use, seed for the synthetic backfill, both for the two mixed."
  ),
  appVersion: described(AppVersion, "One released Polaris version, such as 0.12.3. Default: all."),
  performanceClass: described(PerformanceClass, "How capable the hardware is. Default: all."),
};

const channel = described(Schema.Literals(CHANNEL_CHOICES), "Release channel. Default all.");

export const OverviewInput = Schema.Struct(shared);

export const QueryInput = Schema.Struct({
  view: Schema.Literals(VIEWS).annotate({
    description:
      "latency: time to first token, tokens per second, Turn duration. budgets: Desktop App workspace switch, frame time, memory. tokens: each Model's share. adoption: installations using each feature. onboarding: installations reaching each step. crashes: crash reports and errors by tag.",
  }),
  by: described(
    Schema.Literals(BY),
    "Breakdown. latency: model (default), harness, performanceClass or channel. budgets: performanceClass (default) or day. tokens: model (default) or day. crashes: channel (default) or day."
  ),
  ...shared,
  channel,
  measure: described(
    Schema.Literals(MEASURES),
    "tokens only: what to share out. Default outputTokens."
  ),
  sessionStart: described(
    SessionStartKind,
    "tokens only: how the sessions were started. Default: all."
  ),
});

export type OverviewInput = typeof OverviewInput.Type;

export type QueryInput = typeof QueryInput.Type;

/** Every input of either tool, with what it may be. */
const ALLOWED = new Map([
  ["view", VIEWS.join(", ")],
  ["by", BY.join(", ")],
  ["days", RANGE_CHOICES.join(", ")],
  ["origin", ORIGIN_CHOICES.join(", ")],
  ["channel", CHANNEL_CHOICES.join(", ")],
  ["appVersion", "a released version such as 0.12.3"],
  ["performanceClass", PERFORMANCE_CLASSES.join(", ")],
  ["measure", MEASURES.join(", ")],
  ["sessionStart", SESSION_START_KINDS.join(", ")],
]);

export interface Finding {
  readonly code: string;
  readonly message: string;
  readonly fix: string;
}

type Parsed<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly finding: Finding };

export const Arguments = Schema.Record(Schema.String, Schema.Json);

export type Arguments = typeof Arguments.Type;

/** Decodes `args`, or names every bad field at once, so a caller fixes them in one try. */
const parse = <A>(
  schema: Schema.Codec<A>,
  inputs: ReadonlyArray<string>,
  required: Arguments,
  args: Arguments
): Parsed<A> => {
  const decode = Schema.decodeUnknownOption(schema);
  const unknown = Object.keys(args).filter((key) => !inputs.includes(key));

  // Each field is tried alone, beside valid values of the required ones.
  const wrong = inputs.filter((key) =>
    key in args ? Option.isNone(decode({ ...required, [key]: args[key] })) : key in required
  );

  const value = decode(args);

  if (unknown.length === 0 && Option.isSome(value)) return { ok: true, value: value.value };

  const message = [
    ...(unknown.length > 0 ? [`not an input of this tool: ${unknown.join(", ")}`] : []),
    ...(wrong.length > 0 ? [`missing or not allowed: ${wrong.join(", ")}`] : []),
  ].join("; ");

  const fix = [
    ...wrong.map((key) => `${key} is one of: ${ALLOWED.get(key)}.`),
    ...(unknown.length > 0 ? [`The inputs are ${inputs.join(", ")}.`] : []),
  ].join(" ");

  return { ok: false, finding: { code: "E-TELEMETRY-INPUT", message, fix } };
};

export const parseOverview = (args: Arguments): Parsed<OverviewInput> =>
  parse(OverviewInput, Object.keys(OverviewInput.fields), {}, args);

const misfit = (message: string, fix: string) =>
  ({ ok: false, finding: { code: "E-TELEMETRY-BREAKDOWN", message, fix } }) as const;

export const parseQuery = (args: Arguments): Parsed<QueryInput> => {
  const parsed = parse(QueryInput, Object.keys(QueryInput.fields), { view: "latency" }, args);

  if (!parsed.ok) return parsed;
  const { view, by, measure, sessionStart } = parsed.value;
  const allowed: ReadonlyArray<By> = VIEW_BY[view];

  if (by !== undefined && !allowed.includes(by))
    return misfit(
      `${view} can't be broken down by ${by}`,
      allowed.length === 0
        ? `Leave by out for ${view}.`
        : `For ${view}, by is ${allowed.join(" or ")}.`
    );

  if (view !== "tokens" && (measure !== undefined || sessionStart !== undefined))
    return misfit(
      `measure and sessionStart don't apply to ${view}`,
      "Leave them out, or ask for the tokens view."
    );

  return parsed;
};

export const filtersOf = (input: OverviewInput & Partial<QueryInput>): DashboardFilters => ({
  origin: input.origin ?? "live",
  range: input.days ?? 30,
  channel: input.channel ?? "all",
  appVersion: input.appVersion ?? null,
  performanceClass: input.performanceClass ?? null,
});

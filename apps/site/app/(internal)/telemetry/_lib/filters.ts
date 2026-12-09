/** The dashboards' URL filters: origin, range and channel, parsed from search params. */
import type { TelemetryQueryFilter } from "@polaris/telemetry/query";
import { Option, Schema } from "effect";

export const ORIGIN_CHOICES = ["live", "seed", "both"] as const;

export const RANGE_CHOICES = [7, 30, 90] as const;

export const CHANNEL_CHOICES = ["all", "stable", "nightly"] as const;

const Origin = Schema.Literals(ORIGIN_CHOICES);

const Range = Schema.Literals(["7", "30", "90"]);

const Channel = Schema.Literals(CHANNEL_CHOICES);

const RANGES = { "7": 7, "30": 30, "90": 90 } as const satisfies Record<string, RangeChoice>;

type Mutable<A> = { -readonly [K in keyof A]: A[K] };

export type OriginChoice = (typeof ORIGIN_CHOICES)[number];

export type RangeChoice = (typeof RANGE_CHOICES)[number];

export type ChannelChoice = (typeof CHANNEL_CHOICES)[number];

export interface DashboardFilters {
  readonly origin: OriginChoice;
  readonly range: RangeChoice;
  readonly channel: ChannelChoice;
}

export type SearchParams = Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;

/** The first value of a search param, when it is a string. */
export const param = (params: SearchParams, key: string): string | undefined => {
  return [params[key]].flat()[0];
};

const pick = <A>(schema: Schema.Codec<A>, value: string | undefined, fallback: A): A =>
  Option.getOrElse(Schema.decodeUnknownOption(schema)(value), () => fallback);

/** Live Reports by default, so seeded backfill never mixes into a number unasked. */
export const parseFilters = (params: SearchParams): DashboardFilters => ({
  origin: pick(Origin, param(params, "origin"), "live"),
  range: RANGES[pick(Range, param(params, "range"), "30")],
  channel: pick(Channel, param(params, "channel"), "all"),
});

export const toQueryFilter = (filters: DashboardFilters): TelemetryQueryFilter => {
  const filter: Mutable<TelemetryQueryFilter> = { rangeDays: filters.range };

  if (filters.origin !== "both") filter.origin = filters.origin;

  if (filters.channel !== "all") filter.channel = filters.channel;

  return filter;
};

/** A dashboard URL with `changes` applied over the current filters and extra params. */
export const hrefWith = (
  path: string,
  filters: DashboardFilters,
  extra: Readonly<Record<string, string>>,
  changes: Readonly<Record<string, string>>
): string => {
  const merged = {
    origin: filters.origin,
    range: String(filters.range),
    channel: filters.channel,
    ...extra,
    ...changes,
  } satisfies Record<string, string>;

  return `${path}?${new URLSearchParams(merged).toString()}`;
};

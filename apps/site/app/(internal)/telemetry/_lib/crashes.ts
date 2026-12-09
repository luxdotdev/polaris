import {
  CRASH_RETENTION_DAYS,
  type CrashCountRow,
  type ReportingHostsRow,
  type TelemetryQueryFilter,
} from "@polaris/telemetry/query";
import { Match } from "effect";
import type { Sources } from "./sources";

export const CRASH_CHANNELS = ["stable", "nightly"] as const;

type CrashChannel = (typeof CRASH_CHANNELS)[number];

export interface CrashData {
  readonly status: "available" | "seed-only" | "unavailable";
  readonly rangeDays: number;
  readonly byChannel: ReadonlyArray<CrashCountRow>;
  readonly byDay: ReadonlyArray<CrashCountRow>;
  readonly reporters: ReadonlyArray<ReportingHostsRow>;
}

export const crashAvailability = (status: CrashData["status"]): string | null =>
  Match.value(status).pipe(
    Match.when("available", () => null),
    Match.when("seed-only", () => "Crash reports are not part of the seeded backfill."),
    Match.when("unavailable", () => "Crash reports are temporarily unavailable."),
    Match.exhaustive
  );

export const crashRateDefinition = (rangeDays: number): string =>
  `Last ${rangeDays} days of live data. The rate is distinct crash reports per 100 installations that sent an hourly report in the same window and channel.`;

export async function readCrashData(
  sources: Sources,
  filter: TelemetryQueryFilter,
  includeDays: boolean
): Promise<CrashData> {
  const rangeDays = filter.rangeDays === 7 ? 7 : CRASH_RETENTION_DAYS;
  const empty = { rangeDays, byChannel: [], byDay: [], reporters: [] };

  if (filter.origin === "seed") return { status: "seed-only", ...empty };

  const live = { ...filter, rangeDays, origin: "live" } as const;

  try {
    const [byChannel, byDay, reporters] = await Promise.all([
      sources.crashesBy(live, "channel"),
      includeDays ? sources.crashesBy(live, "day") : [],
      sources.internal.reportingHostsBy(live, "channel"),
    ]);

    return { status: "available", rangeDays, byChannel, byDay, reporters };
  } catch {
    return { status: "unavailable", ...empty };
  }
}

export const crashRatesByChannel = (data: CrashData) => {
  const forChannel = (channel: CrashChannel) => {
    const reports = data.byChannel
      .filter((row) => row.bucket === channel)
      .reduce((total, row) => total + row.totalCount, 0);

    const installations = data.reporters.find((row) => row.bucket === channel)?.activeHosts ?? 0;

    return {
      reports,
      installations,
      rate: installations === 0 ? null : (reports / installations) * 100,
    };
  };

  return { stable: forChannel("stable"), nightly: forChannel("nightly") };
};

/** What the server hands each view: the snapshot cut down to what that view draws (ENG-1390). */
import { harnessName, OTHER } from "../../../lib/stats/names";
import { daysOf } from "../../../lib/stats/records";
import type { RangeStats, StatsSnapshot } from "../../../lib/stats/types";

type ByRange<T> = Readonly<Record<"7" | "30" | "90", T>>;

const byRange = <T>(snapshot: StatsSnapshot, pick: (stats: RangeStats) => T): ByRange<T> => ({
  "7": pick(snapshot.ranges["7"]),
  "30": pick(snapshot.ranges["30"]),
  "90": pick(snapshot.ranges["90"]),
});

/** Display names for every group key the view can show. */
export interface Names {
  readonly models: Readonly<Record<string, string>>;
  readonly labs: Readonly<Record<string, string>>;
  readonly harnesses: Readonly<Record<string, string>>;
}

const names = (snapshot: StatsSnapshot): Names => {
  const harnesses = new Set<string>();

  for (const stats of Object.values(snapshot.ranges)) {
    for (const row of stats.speed) harnesses.add(row.harness);

    for (const row of stats.harnesses) harnesses.add(row.harness);

    for (const row of stats.mix.harness) harnesses.add(row.bucket);
  }

  return {
    models: Object.fromEntries(
      Object.entries(snapshot.models).map(([key, info]) => [key, info.name])
    ),
    labs: Object.fromEntries(Object.entries(snapshot.models).map(([key, info]) => [key, info.lab])),
    harnesses: Object.fromEntries(
      [...harnesses].map((kind) => [kind, kind === OTHER ? OTHER : harnessName(kind)])
    ),
  };
};

const days = (snapshot: StatsSnapshot) => byRange(snapshot, (stats) => daysOf(stats));

export const modelsViewData = (snapshot: StatsSnapshot) => ({
  names: names(snapshot),
  days: days(snapshot),
  /** The longest range's daily rows; shorter ranges are its last days (the floor is per day). */
  modelShare: snapshot.ranges["90"].modelShare,
  ranges: byRange(snapshot, ({ range, headline, arrivals, reach, preference, speed, mix }) => ({
    range,
    headline,
    arrivals,
    reach,
    preference,
    speed,
    mix,
  })),
});

export type ModelsViewData = ReturnType<typeof modelsViewData>;

export const labsViewData = (snapshot: StatsSnapshot) => ({
  days: days(snapshot),
  labShare: snapshot.ranges["90"].labShare,
});

export type LabsViewData = ReturnType<typeof labsViewData>;

export const harnessesViewData = (snapshot: StatsSnapshot) => ({
  names: names(snapshot),
  ranges: byRange(snapshot, (stats) => stats.harnesses),
});

export type HarnessesViewData = ReturnType<typeof harnessesViewData>;

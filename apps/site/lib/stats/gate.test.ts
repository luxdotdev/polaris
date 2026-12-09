import { describe, expect, test } from "bun:test";
import { bundledPrices } from "@polaris/client/usage";
import { navLinksFor } from "../../components/links";
import { LICENSE, toJson, UNAVAILABLE_MESSAGE, unavailableCsv, unavailableJson } from "./export";
import { PUBLIC_STATS } from "./floor";
import { statsGateOpen } from "./gate";
import { publicStatsFrom, statsData, statsSnapshotFor } from "./index";
import type { StatsRecordSource } from "./records";
import { buildSnapshot } from "./snapshot";
import type { StatsOptions } from "./types";

const DAY = "2026-12-08";

/** A source whose last day has `count` Hosts that sent a Report. */
const reportingHosts = (count: number, eligible = count): StatsRecordSource => ({
  latestDay: async () => DAY,
  records: async () => ({
    usage: [],
    eligibleFrom: new Map(Array.from({ length: eligible }, (_, i) => [`h${i}`, DAY])),
    environment: Array.from({ length: count }, (_, i) => ({
      day: DAY,
      host: `h${i}`,
      os: "macos",
      performanceClass: "mid",
    })),
  }),
});

const snapshotOf = (count: number, options: StatsOptions = PUBLIC_STATS) =>
  buildSnapshot(reportingHosts(count), bundledPrices(), options);

describe("the public gate", () => {
  test("stays closed at 24 live Hosts on the last day", async () => {
    expect(statsGateOpen(await snapshotOf(24))).toBe(false);
    expect(publicStatsFrom(await snapshotOf(24))).toEqual({ available: false });
  });

  test("24 fresh installations and one eligible Host do not open the gate", async () => {
    const snapshot = await buildSnapshot(reportingHosts(25, 1), bundledPrices());

    expect(snapshot.latestDayHosts).toBe(1);
    expect(publicStatsFrom(snapshot)).toEqual({ available: false });
  });

  test("opens at 25 eligible live Hosts on the last day", async () => {
    const snapshot = await snapshotOf(25);

    expect(statsGateOpen(snapshot)).toBe(true);
    expect(publicStatsFrom(snapshot)).toEqual({ available: true, snapshot });
  });

  test("never opens on seed Reports", async () => {
    expect(statsGateOpen(await snapshotOf(40, { floor: 25, origin: "both" }))).toBe(false);
  });

  test("hides the nav's Stats link while closed", () => {
    expect(navLinksFor(false).some((link) => link.href === "/stats")).toBe(false);
    expect(navLinksFor(true).some((link) => link.href === "/stats")).toBe(true);
  });
});

describe("in production", () => {
  const production = { NODE_ENV: "production" };

  test("no Axiom credentials means no figures at all, not fixtures", async () => {
    expect(statsData("live", production)).toBeNull();
    expect(publicStatsFrom(await statsSnapshotFor(PUBLIC_STATS, production))).toEqual({
      available: false,
    });
  });

  test("Axiom credentials mean real data, never labelled sample", () => {
    const data = statsData("live", {
      ...production,
      POLARIS_STATS_AXIOM_TOKEN: "xaat-test",
      POLARIS_STATS_AXIOM_DATASET: "telemetry",
    });

    expect(data?.sample).toBe(false);
  });
});

test("development without credentials shows labelled sample fixtures", () => {
  expect(statsData("live", { NODE_ENV: "development" })?.sample).toBe(true);
});

describe("downloads", () => {
  test("say available: false and carry no figures while the gate is closed", () => {
    const json: unknown = JSON.parse(unavailableJson());

    expect(json).toEqual({ available: false, license: LICENSE, message: UNAVAILABLE_MESSAGE });
    expect(unavailableCsv()).toContain("# available: false.");
    expect(unavailableCsv().trim().split("\n").at(-1)).toBe("table,day,group,metric,value");
  });

  test("say available: true once it opens", async () => {
    const json: unknown = JSON.parse(toJson(await snapshotOf(25), 7));

    expect(json).toMatchObject({ available: true });
  });
});

import { describe, expect, test } from "bun:test";
import { bundledPrices } from "@polaris/client/usage";
import {
  emptyHistogram,
  HISTOGRAM_SPECS,
  type SessionStartKind,
  type TelemetryReport,
} from "@polaris/telemetry";
import { generateTelemetryFixtures } from "@polaris/telemetry/fixtures";
import { PUBLIC_FLOOR, PUBLIC_STATS } from "./floor";
import { OTHER } from "./names";
import { averagePreference, averageReach } from "./reach";
import {
  type HostDayUsage,
  recordsFromReports,
  reportRecordSource,
  type StatsRecords,
} from "./records";
import { dailyShare, labGroup, modelGroup } from "./share";
import { buildSnapshot } from "./snapshot";
import { harnessRanking, mix, modelSpeed } from "./tables";

const DAY = "2026-12-01";

const usage = (
  host: string,
  model: string,
  outputTokens: number,
  options: { harness?: string; day?: string; sessionStart?: SessionStartKind } = {}
): HostDayUsage => ({
  day: options.day ?? DAY,
  host,
  model,
  harness: options.harness ?? "claude",
  sessionStart: options.sessionStart ?? "interactive",
  turns: 1,
  inputTokens: 0,
  outputTokens,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  tokensPerSec: emptyHistogram(HISTOGRAM_SPECS.tokensPerSec.bounds),
  ttftMs: emptyHistogram(HISTOGRAM_SPECS.ttftMs.bounds),
});

const hosts = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`);

const noSpend = () => 0;

const groups = (rows: ReadonlyArray<{ readonly group: string }>) =>
  rows.map((row) => row.group).sort();

describe("the 25-Host floor", () => {
  test("is 25", () => {
    expect(PUBLIC_FLOOR).toBe(25);
  });

  test("a Model on fewer Hosts than the floor that day folds into Other", () => {
    const rows = [
      ...hosts("a", 25).map((h) => usage(h, "claude-opus-5-5", 10)),
      ...hosts("b", 24).map((h) => usage(h, "gpt-6.2-sol", 10)),
    ];

    const share = dailyShare(rows, modelGroup, noSpend);

    expect(groups(share)).toEqual([OTHER, "claude-opus-5-5"]);
    expect(share.find((row) => row.group === OTHER)?.outputTokens).toBe(240);
  });

  test("the floor counts Hosts per day, not over the range", () => {
    const rows = [
      ...hosts("a", 30).map((h) => usage(h, "claude-opus-5-5", 10)),
      ...hosts("b", 20).map((h) => usage(h, "gpt-6.2-sol", 10)),
      ...hosts("c", 20).map((h) => usage(h, "gpt-6.2-sol", 10, { day: "2026-12-02" })),
    ];

    const share = dailyShare(rows, modelGroup, noSpend);

    expect(share.some((row) => row.group === "gpt-6.2-sol")).toBe(false);
  });

  test("a lab on fewer Hosts than the floor folds into Other, and custom has no lab", () => {
    const rows = [
      ...hosts("a", 30).map((h) => usage(h, "claude-opus-5-5", 10)),
      ...hosts("x", 10).map((h) => usage(h, "grok-4.7", 10)),
      ...hosts("c", 30).map((h) => usage(h, "custom", 10)),
    ];

    expect(groups(dailyShare(rows, labGroup, noSpend))).toEqual(["Anthropic", OTHER]);
  });

  test("a lab past the floor shows even when each of its Models is under it", () => {
    const rows = [
      ...hosts("a", 15).map((h) => usage(h, "gemini-4-neon-high", 10)),
      ...hosts("b", 15).map((h) => usage(h, "gemini-3.8-flash", 10)),
    ];

    expect(groups(dailyShare(rows, labGroup, noSpend))).toEqual(["Google"]);
    expect(groups(dailyShare(rows, modelGroup, noSpend))).toEqual([OTHER]);
  });

  test("a Harness on fewer Hosts than the floor ranks as Other, last", () => {
    const rows = [
      ...hosts("a", 30).map((h) => usage(h, "claude-opus-5-5", 10)),
      ...hosts("b", 10).map((h) => usage(h, "gpt-6.2-sol", 1000, { harness: "codex" })),
    ];

    const ranking = harnessRanking(rows, 1);

    expect(ranking.map((row) => row.harness)).toEqual(["claude", OTHER]);
    expect(ranking[1]?.topModel).toBeNull();
  });

  test("a Harness's top Model must clear the floor within that Harness", () => {
    const rows = [
      ...hosts("a", 30).map((h) => usage(h, "claude-sonnet-5-5", 10, { harness: "opencode" })),
      ...hosts("b", 20).map((h) => usage(h, "deepseek-v4-pro", 1000, { harness: "opencode" })),
      ...hosts("c", 30).map((h) => usage(h, "deepseek-v4-pro", 10, { harness: "claude" })),
    ];

    const opencode = harnessRanking(rows, 1).find((row) => row.harness === "opencode");

    expect(opencode?.topModel).toBe("claude-sonnet-5-5");
  });

  test("a Model's top Harness in the speed table must clear the floor with that Model", () => {
    const rows = [
      ...hosts("a", 30).map((h) => usage(h, "claude-opus-5-5", 10)),
      ...hosts("b", 3).map((h) => usage(h, "claude-opus-5-5", 10_000, { harness: "cursor" })),
      ...hosts("c", 30).map((h) => usage(h, "gpt-6.2-sol", 10, { harness: "cursor" })),
    ];

    const opus = modelSpeed(rows, noSpend).find((row) => row.group === "claude-opus-5-5");

    expect(opus?.harness).toBe("claude");
  });

  test("a floor of 0 names every group, for internal views", () => {
    const rows = [
      ...hosts("a", 30).map((h) => usage(h, "claude-opus-5-5", 10)),
      usage("b0", "gpt-6.2-sol", 10, { harness: "codex" }),
    ];

    expect(groups(dailyShare(rows, modelGroup, noSpend, 0))).toEqual([
      "claude-opus-5-5",
      "gpt-6.2-sol",
    ]);
    expect(harnessRanking(rows, 1, 0).map((row) => row.harness)).toEqual(["claude", "codex"]);
    expect(modelSpeed(rows, noSpend, 0).find((row) => row.group === "gpt-6.2-sol")?.harness).toBe(
      "codex"
    );
  });

  test("speed, spend and the Harness, OS and Performance Class mixes fold small groups", () => {
    const records: StatsRecords = {
      usage: [
        ...hosts("a", 30).map((h) => usage(h, "claude-opus-5-5", 10)),
        ...hosts("b", 10).map((h) => usage(h, "gpt-6.2-sol", 10, { harness: "codex" })),
      ],
      environment: [
        ...hosts("a", 30).map((host) => ({
          day: DAY,
          host,
          os: "darwin",
          performanceClass: "high",
        })),
        ...hosts("b", 10).map((host) => ({
          day: DAY,
          host,
          os: "windows",
          performanceClass: "low",
        })),
      ],
    };

    const mixes = mix(records);

    expect(groups(modelSpeed(records.usage, noSpend))).toEqual([OTHER, "claude-opus-5-5"]);
    expect(mixes.harness.map((row) => row.bucket)).toEqual(["claude", OTHER]);
    expect(mixes.os.map((row) => row.bucket)).toEqual(["darwin", OTHER]);
    expect(mixes.performanceClass.map((row) => row.bucket)).toEqual(["high", OTHER]);
  });
});

describe("Reach and Preference", () => {
  // Day 1: 100 Hosts. 55 run A only; 5 run A and more of C; 30 run A and more of B; 10 run B only.
  // Day 2: 50 Hosts run A only.
  const rows = [
    ...hosts("a", 55).map((h) => usage(h, "claude-opus-5-5", 100)),
    ...hosts("c", 5).flatMap((h) => [usage(h, "claude-opus-5-5", 100), usage(h, "grok-4.7", 500)]),
    ...hosts("ab", 30).flatMap((h) => [
      usage(h, "claude-opus-5-5", 100),
      usage(h, "gpt-6.2-sol", 200, { harness: "codex" }),
    ]),
    ...hosts("b", 10).map((h) => usage(h, "gpt-6.2-sol", 100, { harness: "codex" })),
    ...hosts("d2-", 50).map((h) => usage(h, "claude-opus-5-5", 100, { day: "2026-12-02" })),
  ];

  const asMap = (shares: ReadonlyArray<{ group: string; share: number }>) =>
    Object.fromEntries(shares.map((s) => [s.group, Number(s.share.toFixed(4))]));

  test("Reach is the share of active Hosts that ran the Model, averaged per day", () => {
    expect(asMap(averageReach(rows, 2, modelGroup))).toEqual({
      "claude-opus-5-5": 0.95,
      "gpt-6.2-sol": 0.2,
      [OTHER]: 0.025,
    });
  });

  test("Preference is the share whose most-used Model by output tokens it is", () => {
    expect(asMap(averagePreference(rows, 2, modelGroup))).toEqual({
      "claude-opus-5-5": 0.775,
      "gpt-6.2-sol": 0.2,
      [OTHER]: 0.025,
    });
  });

  test("a day with no data counts as zero in the average", () => {
    expect(asMap(averageReach(rows, 4, modelGroup))["claude-opus-5-5"]).toBe(0.475);
  });
});

describe("seed Reports", () => {
  const live = generateTelemetryFixtures({ days: 14, hosts: 30, seed: 7 });
  const seed = generateTelemetryFixtures({ days: 14, hosts: 30, seed: 8, origin: "seed" });
  const window = { first: "2026-11-01", last: "2026-12-31" };

  test("never become records", () => {
    const records = recordsFromReports([...live, ...seed], window);
    const seedHosts = new Set<string>(seed.map((report: TelemetryReport) => report.installationId));

    expect(records.usage.length).toBeGreaterThan(0);
    expect(records.usage.some((row) => seedHosts.has(row.host))).toBe(false);
    expect(records.environment.some((row) => seedHosts.has(row.host))).toBe(false);
  });

  test("leave every published figure unchanged", async () => {
    const now = new Date("2026-12-09T00:00:00Z");
    const table = bundledPrices();

    const withSeed = await buildSnapshot(
      reportRecordSource([...live, ...seed]),
      table,
      PUBLIC_STATS,
      now
    );

    const liveOnly = await buildSnapshot(reportRecordSource(live), table, PUBLIC_STATS, now);

    expect(withSeed).toEqual(liveOnly);
  });

  test("count only where an internal view asks for them", () => {
    const seedHosts = new Set<string>(seed.map((report: TelemetryReport) => report.installationId));

    const hostsOf = (origin: "seed" | "both") =>
      new Set(recordsFromReports([...live, ...seed], window, origin).usage.map((row) => row.host));

    expect([...hostsOf("seed")].every((host) => seedHosts.has(host))).toBe(true);
    expect(hostsOf("both").size).toBe(60);
  });
});

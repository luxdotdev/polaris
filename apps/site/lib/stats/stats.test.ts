import { describe, expect, test } from "bun:test";
import { bundledPrices } from "@polaris/client/usage";
import {
  emptyHistogram,
  HISTOGRAM_SPECS,
  recordHistogramSample,
  type SessionStartKind,
  type TelemetryReport,
} from "@polaris/telemetry";
import { generateTelemetryFixtures } from "@polaris/telemetry/fixtures";
import { toCsv, toJson } from "./export";
import { PUBLIC_FLOOR, PUBLIC_STATS } from "./floor";
import { OTHER } from "./names";
import { averagePreference, averageReach } from "./reach";
import {
  type HostDayUsage,
  recordsFromReports,
  reportRecordSource,
  type StatsRecords,
} from "./records";
import { arrivals, dailyShare, inScope, labGroup, modelGroup } from "./share";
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

describe("range tables label usage before rolling it up", () => {
  test("a Model and Harness that reach 25 distinct Hosts only across days are never named", () => {
    const rows = [
      ...hosts("a", 13).map((h) => usage(h, "gpt-6.2-sol", 10, { harness: "codex" })),
      ...hosts("b", 12).map((h) =>
        usage(h, "gpt-6.2-sol", 20, { harness: "codex", day: "2026-12-02" })
      ),
    ];

    expect(modelSpeed(rows, (row) => row.outputTokens / 10)).toMatchObject([
      { group: OTHER, harness: OTHER, outputTokens: 370, turns: 25, spendUsd: 37 },
    ]);
    expect(harnessRanking(rows, 2)).toEqual([
      { harness: OTHER, topModel: null, outputTokens: 370, turns: 25, reach: 1 },
    ]);
  });

  test("only the days a Model clears the floor contribute to its named speed and spend", () => {
    const model = "gpt-6.2-sol";

    const speed = (row: HostDayUsage, tokensPerSec: number, ttftMs: number): HostDayUsage => ({
      ...row,
      tokensPerSec: recordHistogramSample(
        row.tokensPerSec,
        HISTOGRAM_SPECS.tokensPerSec.bounds,
        tokensPerSec
      ),
      ttftMs: recordHistogramSample(row.ttftMs, HISTOGRAM_SPECS.ttftMs.bounds, ttftMs),
    });

    const rows = [
      ...hosts("a", 25).map((h) => speed(usage(h, model, 10, { harness: "codex" }), 7, 150)),
      speed(usage("a0", model, 100, { harness: "codex", day: "2026-12-02" }), 90, 4_000),
    ];

    expect(modelSpeed(rows, (row) => row.outputTokens / 10)).toEqual([
      {
        group: model,
        harness: "codex",
        outputTokens: 250,
        turns: 25,
        spendUsd: 25,
        tokensPerSec: 7.5,
        ttftMs: 175,
      },
      {
        group: OTHER,
        harness: OTHER,
        outputTokens: 100,
        turns: 1,
        spendUsd: 10,
        tokensPerSec: 90,
        ttftMs: 3_500,
      },
    ]);
    expect(harnessRanking(rows, 2)).toMatchObject([
      { harness: "codex", topModel: model, outputTokens: 250, reach: 0.5 },
      { harness: OTHER, topModel: null, outputTokens: 100, reach: 0.5 },
    ]);
  });

  test("top Harness and top Model exclude tokens from days their pair was under the floor", () => {
    const a = "claude-opus-5-5";
    const b = "gpt-6.2-sol";
    const next = "2026-12-02";

    const rows = [
      ...["a", "b"].map((host) => usage(host, a, 5, { harness: "codex" })),
      ...["c", "d"].map((host) => usage(host, b, 7, { harness: "codex" })),
      usage("a", a, 1000, { harness: "codex", day: next }),
      ...["a", "b"].map((host) => usage(host, a, 10, { day: next })),
      ...["c", "d"].map((host) => usage(host, b, 7, { harness: "codex", day: next })),
    ];

    expect(modelSpeed(rows, noSpend, 2).find((row) => row.group === a)).toMatchObject({
      harness: "claude",
      outputTokens: 1030,
    });
    expect(harnessRanking(rows, 2, 2).find((row) => row.harness === "codex")).toMatchObject({
      topModel: b,
      outputTokens: 1038,
    });
  });

  test("mix counts one daily bucket per Host, then folds and weights by Host-days", () => {
    const first = DAY;
    const next = "2026-12-02";

    const assignments = [
      { host: "a", day: first, harness: "claude", os: "linux", performanceClass: "high" },
      { host: "b", day: first, harness: "claude", os: "linux", performanceClass: "high" },
      { host: "x", day: first, harness: "opencode", os: "darwin", performanceClass: "mid" },
      { host: "a", day: next, harness: "claude", os: "linux", performanceClass: "high" },
      { host: "c", day: next, harness: "codex", os: "windows", performanceClass: "low" },
      { host: "d", day: next, harness: "codex", os: "windows", performanceClass: "low" },
      { host: "y", day: next, harness: "opencode", os: "darwin", performanceClass: "mid" },
    ];

    const model = "claude-opus-5-5";

    const result = mix(
      {
        usage: [
          ...assignments.map(({ host, day, harness }) => usage(host, model, 10, { day, harness })),
          usage("x", model, 7),
        ],
        environment: assignments,
      },
      2
    );

    const shares = (rows: typeof result.os) =>
      Object.fromEntries(rows.map(({ bucket, share }) => [bucket, share]));

    expect(shares(result.harness)).toEqual({ claude: 2 / 7, codex: 2 / 7, [OTHER]: 3 / 7 });
    expect(shares(result.os)).toEqual({ linux: 2 / 7, windows: 2 / 7, [OTHER]: 3 / 7 });
    expect(shares(result.performanceClass)).toEqual({ high: 2 / 7, low: 2 / 7, [OTHER]: 3 / 7 });
  });
});

test("arrivals keep known release dates only for the range's published Model series in that scope", () => {
  const window = { first: "2026-11-17", last: "2026-11-20" };

  const rows = [
    ...["a", "b"].map((host) =>
      usage(host, "gemini-4-neon-high", 10, {
        day: "2026-11-19",
        sessionStart: "constellation-worker",
      })
    ),
    ...["a", "b"].flatMap((host) => [
      usage(host, "gpt-6.2-sol", 10, { day: "2026-11-18" }),
      usage(host, "claude-opus-5-5", 10, { day: "2026-11-19" }),
      usage(host, "glm-5.4", 10, { day: "2026-11-23" }),
    ]),
    usage("a", "gpt-6.2-astra", 100, { day: "2026-11-17" }),
  ];

  const share = dailyShare(rows, modelGroup, noSpend, 2);

  const interactive = dailyShare(
    rows.filter((row) => inScope("interactive", row)),
    modelGroup,
    noSpend,
    2
  );

  expect(arrivals(share, window)).toEqual([
    { group: "gpt-6.2-sol", day: "2026-11-17" },
    { group: "gemini-4-neon", day: "2026-11-18" },
  ]);
  expect(arrivals(interactive, window)).toEqual([{ group: "gpt-6.2-sol", day: "2026-11-17" }]);
});

test("downloads name only Models published in the selected range", async () => {
  const old = "gpt-6.2-sol";
  const recent = "gemini-4-neon";
  const suppressed = "gpt-6.2-astra";

  const records: StatsRecords = {
    eligibleFrom: new Map(["a", "b"].map((host) => [host, "2026-11-01"])),
    usage: [
      ...["a", "b"].map((host) => usage(host, old, 30, { day: "2026-11-20" })),
      ...["a", "b"].map((host) => usage(host, recent, 10)),
      usage("a", suppressed, 100, { day: "2026-11-30" }),
      usage("b", suppressed, 100),
    ],
    environment: ["a", "b"].map((host) => ({
      day: DAY,
      host,
      os: "linux",
      performanceClass: "mid",
    })),
  };

  const source = { latestDay: async () => DAY, records: async () => records };
  const snapshot = await buildSnapshot(source, bundledPrices(), { floor: 2, origin: "live" });
  const short = toJson(snapshot, 7);
  const long = toJson(snapshot, 30);
  const csv = toCsv(snapshot, 7);

  expect(JSON.parse(short)).toMatchObject({ models: { [recent]: { name: "Gemini 4 Neon" } } });
  expect(short).not.toContain(old);
  expect(JSON.parse(long)).toMatchObject({ models: { [old]: { name: "GPT-6.2 Sol" } } });
  expect(long).not.toContain(suppressed);
  expect(csv).toContain("On each day, groups with fewer than 2 eligible hosts are Other.");
  expect(csv).toContain(`,${recent},`);
  expect(csv).not.toContain(old);
  expect(csv).not.toContain(suppressed);
});

test("unaged usage stays in Other even when eligible Hosts clear the same groups", async () => {
  const model = "claude-opus-5-5";
  const aged = hosts("aged-", 25);
  const everyone = [...aged, "fresh"];

  const records: StatsRecords = {
    eligibleFrom: new Map(aged.map((host) => [host, DAY])),
    usage: everyone.flatMap((host) => [
      usage(host, model, 10),
      usage(host, model, 20, { sessionStart: "constellation-worker" }),
    ]),
    environment: everyone.map((host) => ({
      host,
      day: DAY,
      os: "linux",
      performanceClass: "mid",
    })),
  };

  const source = { latestDay: async () => DAY, records: async () => records };
  const table = bundledPrices();
  const snapshot = await buildSnapshot(source, table);
  const stats = snapshot.ranges["7"];

  const tokens = (rows: ReadonlyArray<{ group: string; outputTokens: number }>) =>
    Object.fromEntries(rows.map((row) => [row.group, row.outputTokens]));

  expect(snapshot.latestDayHosts).toBe(25);
  expect(stats.headline).toMatchObject({ activeHosts: 25, outputTokens: 780, turns: 52 });
  expect(tokens(stats.modelShare.all)).toEqual({ [model]: 750, [OTHER]: 30 });
  expect(tokens(stats.modelShare.interactive)).toEqual({ [model]: 250, [OTHER]: 10 });
  expect(tokens(stats.modelShare.constellations)).toEqual({ [model]: 500, [OTHER]: 20 });
  expect(tokens(stats.labShare)).toEqual({ Anthropic: 750, [OTHER]: 30 });
  expect(tokens(stats.speed)).toEqual({ [model]: 750, [OTHER]: 30 });
  expect(stats.harnesses).toMatchObject([
    { harness: "claude", topModel: model, outputTokens: 750 },
    { harness: OTHER, topModel: null, outputTokens: 30 },
  ]);
  expect(stats.mix.os).toEqual([
    { bucket: "linux", share: 25 / 26 },
    { bucket: OTHER, share: 1 / 26 },
  ]);
  expect(stats.reach).toEqual([{ group: model, share: 25 / 26 / 7 }]);
  expect(stats.preference).toMatchObject([{ group: model }, { group: OTHER }]);

  const preview = await buildSnapshot(source, table, { origin: "both", floor: 0 });

  expect(preview.ranges["7"].headline.activeHosts).toBe(26);
  expect(tokens(preview.ranges["7"].modelShare.all)).toEqual({ [model]: 780 });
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

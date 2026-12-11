import { expect, test } from "bun:test";
import { ModelPrice, PriceTable, Rates } from "@polaris/client/usage";
import { HISTOGRAM_SPECS, emptyHistogram, recordHistogramSample } from "@polaris/telemetry";
import { type AggregateCount, type AggregateUsage, aggregateRange } from "./aggregate";
import { OTHER } from "./names";

const FIRST = "2026-11-16";

const SECOND = "2026-11-17";

const THROUGH = "2026-11-22";

const OPUS = "claude-opus-5-5";

const SOL = "gpt-6.2-sol";

const FLOOR = 25;

const rates = (output: number) =>
  new Rates({ input: 0, output, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 });

const table = new PriceTable({
  fetchedAt: "2026-11-22T00:00:00.000Z",
  models: {
    [OPUS]: new ModelPrice({
      base: rates(0.01),
      fast: rates(0.03),
      longContext: null,
      source: "litellm",
    }),
  },
});

const usage = (overrides: Partial<AggregateUsage> = {}): AggregateUsage => ({
  day: FIRST,
  model: OPUS,
  harness: "claude",
  sessionStart: "interactive",
  eligible: true,
  turns: 1,
  inputTokens: 0,
  outputTokens: 100,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  tokensPerSec: emptyHistogram(HISTOGRAM_SPECS.tokensPerSec.bounds),
  ttftMs: emptyHistogram(HISTOGRAM_SPECS.ttftMs.bounds),
  ...overrides,
});

const count = (
  day: string,
  kind: AggregateCount["kind"],
  group: string,
  hosts: number,
  secondary = ""
): AggregateCount => ({ day, kind, group, hosts, secondary });

const assemble = (rows: ReadonlyArray<AggregateUsage>, counts: ReadonlyArray<AggregateCount>) =>
  aggregateRange(7, THROUGH, rows, counts, 43, 21, table, FLOOR);

const totals = (rows: ReadonlyArray<{ day: string; group: string; outputTokens: number }>) =>
  Object.fromEntries(rows.map((row) => [`${row.day}/${row.group}`, row.outputTokens]));

test("daily and scope floors fold usage without losing totals, fast spend, or comparisons", () => {
  const stats = assemble(
    [
      usage({ model: `${OPUS}-fast` }),
      usage({ eligible: false, outputTokens: 200 }),
      usage({ model: SOL, harness: "codex", outputTokens: 500 }),
      usage({
        day: SECOND,
        model: SOL,
        harness: "codex",
        sessionStart: "loop-sweep",
        outputTokens: 250,
      }),
      usage({ day: "2026-11-15", outputTokens: 60, turns: 2 }),
      usage({ day: "2026-11-08", outputTokens: 999 }),
      usage({ day: "2026-11-23", outputTokens: 999 }),
    ],
    [
      count(FIRST, "model", OPUS, 25),
      count(FIRST, "interactive", OPUS, 25),
      count(FIRST, "model", SOL, 24),
      count(SECOND, "model", SOL, 25),
      count(SECOND, "constellations", SOL, 24),
      count(FIRST, "lab", "OpenAI", 26),
    ]
  );

  expect(stats.headline).toMatchObject({
    outputTokens: 1050,
    turns: 4,
    activeHosts: 43,
    constellationTurnShare: 0.25,
    previous: { outputTokens: 60, turns: 2, activeHosts: 21 },
  });
  expect(totals(stats.modelShare.all)).toEqual({
    [`${FIRST}/${OPUS}`]: 100,
    [`${FIRST}/${OTHER}`]: 700,
    [`${SECOND}/${SOL}`]: 250,
  });
  expect(totals(stats.modelShare.constellations)).toEqual({ [`${SECOND}/${OTHER}`]: 250 });
  expect(stats.arrivals.all).toEqual([{ day: SECOND, group: SOL }]);
  expect(stats.arrivals.constellations).toEqual([]);
  expect(stats.labShare.find((row) => row.group === "OpenAI")?.outputTokens).toBe(500);
  expect(stats.speed.find((row) => row.group === OPUS)?.spendUsd).toBe(3);
  expect(stats.speed.find((row) => row.group === OTHER)?.spendUsd).toBe(2);
  expect(stats.speed.find((row) => row.group === SOL)?.spendUsd).toBeNull();
});

test("headline speed weights each observation and keeps the previous window separate", () => {
  const measure = (kind: "tokensPerSec" | "ttftMs", value: number, samples: number) => {
    const { bounds } = HISTOGRAM_SPECS[kind];
    let histogram = emptyHistogram(bounds);

    for (let i = 0; i < samples; i += 1)
      histogram = recordHistogramSample(histogram, bounds, value);

    return histogram;
  };

  const stats = assemble(
    [
      usage({ tokensPerSec: measure("tokensPerSec", 40, 3), ttftMs: measure("ttftMs", 500, 3) }),
      usage({ tokensPerSec: measure("tokensPerSec", 100, 1), ttftMs: measure("ttftMs", 1000, 1) }),
      usage({ day: "2026-11-15", tokensPerSec: measure("tokensPerSec", 100, 1) }),
    ],
    [count(FIRST, "model", OPUS, 25)]
  );

  expect(stats.headline.medianTokensPerSec).toBeCloseTo(33.333);
  expect(stats.headline.medianTtftMs).toBeCloseTo(416.667);
  expect(stats.headline.previous.medianTokensPerSec).toBe(90);
  expect(stats.speed[0]?.tokensPerSec).toBeCloseTo(33.333);
});

test("the daily pair floor protects related labels even when both groups rank independently", () => {
  const stats = assemble(
    [
      usage(),
      usage({ harness: "codex", outputTokens: 1000 }),
      usage({ model: SOL, harness: "codex", outputTokens: 50 }),
      usage({ day: SECOND, model: SOL, harness: "codex", outputTokens: 2000 }),
    ],
    [
      count(FIRST, "model", OPUS, 25),
      count(FIRST, "model", SOL, 25),
      count(FIRST, "harness", "claude", 25),
      count(FIRST, "harness", "codex", 35),
      count(FIRST, "pair", OPUS, 25, "claude"),
      count(FIRST, "pair", OPUS, 24, "codex"),
      count(FIRST, "pair", SOL, 25, "codex"),
      count(SECOND, "model", SOL, 24),
      count(SECOND, "harness", "codex", 24),
      count(SECOND, "pair", SOL, 24, "codex"),
    ]
  );

  expect(stats.speed.find((row) => row.group === OPUS)).toMatchObject({
    harness: "claude",
    outputTokens: 1100,
  });
  expect(stats.speed.find((row) => row.group === OTHER)).toMatchObject({
    harness: OTHER,
    outputTokens: 2000,
  });
  expect(stats.harnesses.find((row) => row.harness === "codex")).toMatchObject({
    topModel: SOL,
    outputTokens: 1050,
  });
  expect(stats.harnesses.at(-1)).toMatchObject({
    harness: OTHER,
    topModel: null,
    outputTokens: 2000,
  });
});

test("Reach and Preference average all usage-host days; mixes pool their own daily counts", () => {
  const stats = assemble(
    [usage()],
    [
      count(FIRST, "active", "", 100),
      count(SECOND, "active", "", 50),
      count(FIRST, "model", OPUS, 40),
      count(SECOND, "model", OPUS, 30),
      count(FIRST, "model", SOL, 20),
      count(FIRST, "preference", OPUS, 10),
      count(FIRST, "preference", SOL, 20),
      count(FIRST, "preference", OTHER, 70),
      count(SECOND, "preference", OPUS, 30),
      count(SECOND, "preference", OTHER, 20),
      count(FIRST, "harness", "claude", 30),
      count(FIRST, "harnessReach", "claude", 30),
      count(FIRST, "harnessMix", "claude", 30),
      count(FIRST, "harnessMix", "codex", 24),
      count(FIRST, "harnessMix", OTHER, 46),
      count(SECOND, "harnessMix", "codex", 30),
      count(SECOND, "harnessMix", OTHER, 20),
      count(FIRST, "os", "macos", 50),
      count(SECOND, "os", "macos", 10),
      count(SECOND, "os", "linux", 30),
      count(FIRST, "performanceClass", "high", 30),
      count(FIRST, "performanceClass", "low", 10),
    ]
  );

  expect(stats.reach).toEqual([{ group: OPUS, share: 1 / 7 }]);
  expect(stats.preference.map((row) => row.group)).toEqual([OTHER, OPUS]);
  expect(stats.preference[0]?.share).toBeCloseTo(1.3 / 7);
  expect(stats.preference[1]?.share).toBeCloseTo(0.7 / 7);
  expect(stats.harnesses[0]?.reach).toBeCloseTo(0.3 / 7);
  expect(stats.mix.harness).toEqual([
    { bucket: "claude", share: 0.2 },
    { bucket: "codex", share: 0.2 },
    { bucket: OTHER, share: 0.6 },
  ]);
  expect(stats.mix.os).toEqual([
    { bucket: "macos", share: 50 / 90 },
    { bucket: "linux", share: 30 / 90 },
    { bucket: OTHER, share: 10 / 90 },
  ]);
  expect(stats.mix.performanceClass).toEqual([
    { bucket: "high", share: 0.75 },
    { bucket: OTHER, share: 0.25 },
  ]);
});

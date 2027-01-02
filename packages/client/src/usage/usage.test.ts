import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HARNESS_CATALOGUE,
  LongContextTokens,
  MODEL_CATALOGUE,
  ReportedCost,
  SessionId,
  TokenCounts,
  UsageBucket,
  RETIRED_MODEL_IDS,
} from "@polaris/protocol";
import { Effect } from "effect";
import { bucketCost } from "./cost.ts";
import { bundledPrices, PriceBook, PriceListError } from "./PriceBook.ts";
import {
  auditCataloguePrices,
  buildPriceTable,
  LITELLM_URL,
  MODELS_DEV_URL,
  ModelPrice,
  PriceTable,
  Rates,
  resolvePrice,
  UNPRICED_CATALOGUE_MODELS,
} from "./prices.ts";
import { summarizeUsage } from "./summary.ts";

/** Round prices so the arithmetic below reads plainly: $1, $10… per million tokens. */
const M = 1e-6;

const LITELLM_ENTRIES = {
  "claude-test": {
    input_cost_per_token: 1 * M,
    output_cost_per_token: 10 * M,
    cache_read_input_token_cost: 0.1 * M,
    cache_creation_input_token_cost: 1.25 * M,
    cache_creation_input_token_cost_above_1hr: 2 * M,
    input_cost_per_token_above_200k_tokens: 2 * M,
    output_cost_per_token_above_200k_tokens: 15 * M,
  },
  "gpt-test": {
    input_cost_per_token: 2 * M,
    output_cost_per_token: 20 * M,
    cache_read_input_token_cost: 0.2 * M,
    input_cost_per_token_above_272k_tokens: 4 * M,
    output_cost_per_token_above_272k_tokens: 30 * M,
    cache_read_input_token_cost_above_272k_tokens: 0.4 * M,
    input_cost_per_token_priority: 5 * M,
    output_cost_per_token_priority: 50 * M,
    cache_read_input_token_cost_priority: 0.5 * M,
  },
  "gpt-5.5": { input_cost_per_token: 1 * M, output_cost_per_token: 1 * M },
  "no-output": { input_cost_per_token: 1 * M },
  "bedrock/claude-test": { input_cost_per_token: 99 * M, output_cost_per_token: 99 * M },
  sample_spec: { note: "LiteLLM's own schema entry" },
};

const LITELLM = JSON.stringify(LITELLM_ENTRIES);

const MODELS_DEV = JSON.stringify({
  reseller: { models: { "vendor-model": { cost: { input: 9, output: 9 } } } },
  anthropic: {
    models: {
      "vendor-model": {
        cost: {
          input: 3,
          output: 15,
          cache_read: 0.3,
          tiers: [
            { input: 6, output: 22.5, cache_read: 0.6, tier: { type: "context", size: 200_000 } },
          ],
        },
      },
      "claude-test": { cost: { input: 100, output: 100 } },
      "no-cost": {},
    },
  },
});

const table = buildPriceTable(LITELLM, MODELS_DEV, "2026-09-01T00:00:00.000Z");

const tokens = (t: Partial<TokenCounts> = {}) =>
  new TokenCounts({
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    reasoning: 0,
    cacheWrite1h: 0,
    ...t,
  });

const bucket = (b: {
  model: string;
  tokens: TokenCounts;
  hour?: string;
  harness?: string;
  sessionId?: string | null;
  reportedCost?: ReportedCost | null;
  longContext?: ReadonlyArray<LongContextTokens>;
}) =>
  new UsageBucket({
    hour: b.hour ?? "2026-09-01T10:00:00.000Z",
    harness: b.harness ?? "claude",
    model: b.model,
    sessionId: b.sessionId ? SessionId.make(b.sessionId) : null,
    tokens: b.tokens,
    reportedCost: b.reportedCost ?? null,
    longContext: b.longContext ?? [],
  });

const usd = (value: number) => Math.round(value * 1e9) / 1e9;

describe("price lists", () => {
  test("LiteLLM entries by vendor id; models.dev fills the gaps, the Model's vendor first", () => {
    expect(Object.keys(table.models).sort()).toEqual([
      "claude-test",
      "gpt-5.5",
      "gpt-test",
      "vendor-model",
    ]);
    expect(table.models["claude-test"]?.source).toBe("litellm");

    const vendor = table.models["vendor-model"];
    expect(vendor?.source).toBe("models.dev");
    expect(vendor?.base.input).toBeCloseTo(3 * M);
    expect(vendor?.base.cacheWrite).toBeCloseTo(3.75 * M);
    expect(vendor?.longContext?.above).toBe(200_000);
  });

  test("Meta's LiteLLM model key wins over models.dev resellers", () => {
    const prices = buildPriceTable(
      JSON.stringify({
        "meta/muse-spark-1.3": { input_cost_per_token: 1.25 * M, output_cost_per_token: 4.25 * M },
        "vertex_ai/meta/muse-spark-1.3": {
          input_cost_per_token: 1.688 * M,
          output_cost_per_token: 5.738 * M,
        },
        "kyma/muse-spark-1.3": {
          input_cost_per_token: 1.688 * M,
          output_cost_per_token: 5.738 * M,
        },
      }),
      JSON.stringify({
        aihubmix: {
          models: { "muse-spark-1.3": { cost: { input: 1.375, output: 4.675 } } },
        },
      }),
      "2026-09-01T00:00:00.000Z"
    );

    const price = resolvePrice(prices, "muse-spark-1.3");

    expect(price && [price.rates.input * 1e6, price.rates.output * 1e6]).toEqual([1.25, 4.25]);
  });

  test("rates a list leaves out follow ccusage: writes 1.25×, reads 0.1×, one-hour writes 2× input", () => {
    const price = table.models["gpt-5.5"];

    expect(price?.base.cacheWrite).toBeCloseTo(1.25 * M);
    expect(price?.base.cacheRead).toBeCloseTo(0.1 * M);
    expect(price?.base.cacheWrite1h).toBeCloseTo(2 * M);
  });

  test("unknown Models have no price; -fast uses priority rates, else a known multiplier", () => {
    expect(resolvePrice(table, "claude-unknown")).toBeNull();
    expect(resolvePrice(table, "claude-test-fast")).toBeNull();
    expect(resolvePrice(table, "anthropic/claude-test")?.rates.input).toBeCloseTo(1 * M);
    expect(resolvePrice(table, "openrouter/anthropic/claude-test")?.rates.input).toBeCloseTo(1 * M);
    expect(resolvePrice(table, "gpt-test-fast")?.rates.output).toBeCloseTo(50 * M);
    expect(resolvePrice(table, "gpt-5.5-fast")?.rates.output).toBeCloseTo(2.5 * M);
    expect(resolvePrice(table, "openai/gpt-5.5-fast")?.rates.output).toBeCloseTo(2.5 * M);
  });

  test("LiteLLM first-party vendor prefixes fill missing bare ids while resellers stay out", () => {
    const withGemini = buildPriceTable(
      JSON.stringify({
        "gemini/gemini-4-neon": {
          input_cost_per_token: 3 * M,
          output_cost_per_token: 15 * M,
          cache_read_input_token_cost: 0.15 * M,
          input_cost_per_token_priority: 5.4 * M,
          output_cost_per_token_priority: 27 * M,
        },
        "gemini/claude-test": { input_cost_per_token: 99 * M, output_cost_per_token: 99 * M },
        "claude-test": { input_cost_per_token: 1 * M, output_cost_per_token: 10 * M },
        "openrouter/google/gemini-4-carbon": {
          input_cost_per_token: 4 * M,
          output_cost_per_token: 20 * M,
        },
        "bedrock/ignored": { input_cost_per_token: 1 * M, output_cost_per_token: 1 * M },
      }),
      "{}",
      "2026-12-09T00:00:00.000Z"
    );

    expect(withGemini.models["gemini-4-neon"]?.source).toBe("litellm");
    expect(withGemini.models["claude-test"]?.base.input).toBeCloseTo(1 * M);
    expect(withGemini.models["gemini-4-carbon"]).toBeUndefined();
    expect(withGemini.models.ignored).toBeUndefined();

    // Effort-suffixed Antigravity Gemini ids resolve to the base LiteLLM price and priority tier.
    expect(resolvePrice(withGemini, "gemini-4-neon-medium")?.rates.input).toBeCloseTo(3 * M);
    expect(resolvePrice(withGemini, "gemini-4-neon-xhigh")?.rates.output).toBeCloseTo(15 * M);
    expect(resolvePrice(withGemini, "gemini-4-neon-high-fast")?.rates.input).toBeCloseTo(5.4 * M);
  });
});

describe("bucketCost", () => {
  test("five-minute and one-hour cache writes are priced apart; reasoning is part of output", () => {
    const cost = bucketCost(
      bucket({
        model: "claude-test",
        tokens: tokens({
          input: 1e6,
          cacheRead: 1e6,
          cacheWrite: 3e6,
          cacheWrite1h: 1e6,
          output: 1e6,
          reasoning: 5e5,
        }),
      }),
      table
    );

    // 1 + 0.1 + 2 × 1.25 + 1 × 2 + 10
    expect(usd(cost.estimatedUsd)).toBe(15.6);
    expect(cost.reportedUsd).toBe(0);
  });

  test("a long request is priced entirely at long-context rates, at the Model's threshold", () => {
    const long = tokens({ input: 1e6, output: 1e6 });

    const cost = (model: string, above: number) =>
      usd(
        bucketCost(
          bucket({
            model,
            tokens: tokens({ input: 2e6, output: 2e6 }),
            longContext: [new LongContextTokens({ above, tokens: long })],
          }),
          table
        ).usd
      );

    // Claude: 200k. Short half 1 + 10, long half 2 + 15.
    expect(cost("claude-test", 200_000)).toBe(28);
    // A 272k subset doesn't apply to a 200k Model: all short.
    expect(cost("claude-test", 272_000)).toBe(22);
    // OpenAI: 272k. Short half 2 + 20, long half 4 + 30.
    expect(cost("gpt-test", 272_000)).toBe(56);
  });

  test("a reported cost wins for the tokens it covers; the rest is estimated", () => {
    const cost = bucketCost(
      bucket({
        model: "claude-test",
        tokens: tokens({ input: 2e6, output: 2e6 }),
        reportedCost: new ReportedCost({ usd: 7, tokens: tokens({ input: 1e6, output: 1e6 }) }),
      }),
      table
    );

    expect([cost.reportedUsd, usd(cost.estimatedUsd), usd(cost.usd)]).toEqual([7, 11, 18]);
  });

  test("an unknown Model's tokens are counted as unpriced, never guessed", () => {
    const cost = bucketCost(
      bucket({ model: "mystery", tokens: tokens({ input: 5, output: 7 }) }),
      table
    );

    expect(cost).toEqual({ usd: 0, reportedUsd: 0, estimatedUsd: 0, unpricedTokens: 12 });
  });
});

describe("summarizeUsage", () => {
  test("totals by Harness, Model, Host and local day, and the share through Polaris", () => {
    const summary = summarizeUsage({
      prices: table,
      timeZone: "America/New_York",
      hosts: [
        {
          host: "studio",
          buckets: [
            // 03:00 UTC is still the previous day in New York.
            bucket({
              model: "claude-test",
              hour: "2026-09-02T03:00:00.000Z",
              tokens: tokens({ output: 1e6 }),
              sessionId: "s1",
            }),
            bucket({
              model: "claude-test",
              hour: "2026-09-02T15:00:00.000Z",
              tokens: tokens({ output: 1e6 }),
            }),
          ],
        },
        {
          host: "pi",
          buckets: [
            bucket({
              harness: "codex",
              model: "gpt-test",
              hour: "2026-09-02T15:00:00.000Z",
              tokens: tokens({ output: 1e6 }),
            }),
            bucket({
              harness: "codex",
              model: "mystery",
              hour: "2026-09-02T15:00:00.000Z",
              tokens: tokens({ output: 3 }),
            }),
          ],
        },
      ],
    });

    expect(usd(summary.total.cost.usd)).toBe(40);
    expect(summary.total.unpricedModels).toEqual(["mystery"]);
    expect(summary.total.cost.unpricedTokens).toBe(3);
    expect(usd(summary.polaris.cost.usd)).toBe(10);
    expect(summary.polaris.tokens.output).toBe(1e6);
    expect(summary.byHarness.map((h) => [h.harness, usd(h.total.cost.usd)])).toEqual([
      ["claude", 20],
      ["codex", 20],
    ]);
    expect(summary.byModel.map((m) => `${m.harness}/${m.model}`)).toEqual([
      "claude/claude-test",
      "codex/gpt-test",
      "codex/mystery",
    ]);
    expect(summary.byHost.map((h) => [h.host, usd(h.total.cost.usd)])).toEqual([
      ["studio", 20],
      ["pi", 20],
    ]);
    expect(summary.byDay.map((d) => [d.day, usd(d.total.cost.usd)])).toEqual([
      ["2026-09-01", 10],
      ["2026-09-02", 30],
    ]);
    expect(summary.pricesFetchedAt).toBe("2026-09-01T00:00:00.000Z");
  });
});

describe("PriceBook", () => {
  const dirs: Array<string> = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A price list big enough to be believed, from the fixture's entries. */
  const bigList = () => {
    const filler = Object.fromEntries(
      Array.from({ length: 150 }, (_, i) => [
        `filler-${i}`,
        { input_cost_per_token: M, output_cost_per_token: M },
      ])
    );

    return JSON.stringify({ ...LITELLM_ENTRIES, ...filler });
  };

  const setup = (fetchText: (url: string) => Promise<string>) => {
    const dir = mkdtempSync(join(tmpdir(), "polaris-prices-"));
    dirs.push(dir);
    const cacheFile = join(dir, "prices.json");

    const run = <A, E>(body: Effect.Effect<A, E, PriceBook>) =>
      Effect.runPromise(body.pipe(Effect.provide(PriceBook.layer({ cacheFile, fetchText }))));

    return { cacheFile, run };
  };

  test("uses the bundled snapshot until it has fetched, then the cached fetch", async () => {
    const fetched: Array<string> = [];

    const { cacheFile, run } = setup(async (url) => {
      fetched.push(url);

      return url === LITELLM_URL ? bigList() : MODELS_DEV;
    });

    const before = await run(Effect.flatMap(PriceBook, (book) => book.current));
    expect(before.fetchedAt).toBe(bundledPrices().fetchedAt);

    await run(Effect.flatMap(PriceBook, (book) => book.refresh));
    expect(fetched.sort()).toEqual([LITELLM_URL, MODELS_DEV_URL].sort());
    expect(existsSync(cacheFile)).toBe(true);

    const after = await run(Effect.flatMap(PriceBook, (book) => book.current));
    expect(after.models["vendor-model"]?.source).toBe("models.dev");
    expect(after.fetchedAt).not.toBe(bundledPrices().fetchedAt);
  });

  test("retired Daybreak Blue and Red stay priced after a refresh and a cache load that lack them", async () => {
    const { cacheFile, run } = setup(async (url) => (url === LITELLM_URL ? bigList() : MODELS_DEV));

    const refreshed = await run(Effect.flatMap(PriceBook, (book) => book.refresh));
    expect(refreshed.fetchedAt).not.toBe(bundledPrices().fetchedAt);

    for (const id of RETIRED_MODEL_IDS) {
      expect(resolvePrice(refreshed, id)).toEqual(resolvePrice(bundledPrices(), id));
      expect(resolvePrice(refreshed, id)).not.toBeNull();
    }

    const reloaded = await run(Effect.flatMap(PriceBook, (book) => book.current));
    expect(existsSync(cacheFile)).toBe(true);
    expect(resolvePrice(reloaded, "gpt-daybreak-red-latest")).not.toBeNull();
    expect(auditCataloguePrices(reloaded).missing).not.toContain("gpt-daybreak-blue-latest");
    // Still in the catalogue, but the lists dropped it.
    expect(resolvePrice(refreshed, "mai-code-1.1-flash")).not.toBeNull();
  });

  test("the price audit reports a retired Model that lost its price", () => {
    const bundled = bundledPrices();

    const models = Object.fromEntries(
      Object.entries(bundled.models).filter(([id]) => !id.includes("daybreak"))
    );

    const dropped = new PriceTable({ fetchedAt: bundled.fetchedAt, models });

    expect(auditCataloguePrices(dropped).missing).toEqual([...RETIRED_MODEL_IDS]);
  });

  test("a broken download fails the refresh and keeps the table; models.dev is optional", async () => {
    const broken = setup(async () => "{}");
    const error = await broken.run(Effect.flip(Effect.flatMap(PriceBook, (book) => book.refresh)));
    expect(error).toBeInstanceOf(PriceListError);

    const kept = await broken.run(Effect.flatMap(PriceBook, (book) => book.refreshIfStale));
    expect(kept.fetchedAt).toBe(bundledPrices().fetchedAt);

    const liteLlmOnly = setup(async (url) => {
      if (url === MODELS_DEV_URL) throw new Error("offline");

      return bigList();
    });

    const table = await liteLlmOnly.run(Effect.flatMap(PriceBook, (book) => book.refresh));
    expect(table.models["claude-test"]).toBeDefined();
    expect(table.models["vendor-model"]).toBeUndefined();
  });

  test("every Model in MODEL_CATALOGUE across HARNESS_CATALOGUE resolves a price or is explicitly unpriced", () => {
    const bundled = bundledPrices();

    for (const harness of HARNESS_CATALOGUE) {
      const models = MODEL_CATALOGUE[harness.kind];
      expect(models.length).toBeGreaterThan(0);

      for (const model of models) {
        const price = resolvePrice(bundled, model);

        if (Object.hasOwn(UNPRICED_CATALOGUE_MODELS, model)) {
          expect(price).toBeNull();
          continue;
        }

        expect(price).not.toBeNull();
        expect(price?.rates.input).toBeGreaterThanOrEqual(0);
        expect(price?.rates.output).toBeGreaterThanOrEqual(0);
      }
    }

    expect(auditCataloguePrices(bundled)).toEqual({ missing: [], newlyPriced: [] });
  });

  test("suffixed Antigravity, bracketed, dotted, prefixed and aliased Harness ids resolve against the snapshot", () => {
    const bundled = bundledPrices();
    const neon = resolvePrice(bundled, "gemini-4-neon");
    const opus = resolvePrice(bundled, "claude-opus-5-5");
    const daybreak = resolvePrice(bundled, "gpt-daybreak-blue-latest");

    expect(neon).not.toBeNull();
    expect(opus).not.toBeNull();
    expect(daybreak).not.toBeNull();

    for (const id of [
      "gemini-4-neon-low",
      "gemini-4-neon-medium",
      "gemini-4-neon-high",
      "gemini-4-neon-xhigh",
      "openrouter/google/gemini-4-neon-medium",
    ])
      expect(resolvePrice(bundled, id)).toEqual(neon);

    for (const id of [
      "gemini-4-carbon-low",
      "gemini-4-hydrogen-xhigh",
      "gemini-4-argon-high",
      "gemini-4-neon-high-fast",
      "claude-opus-5-5[1m]-fast",
      "claude-sonnet-4-6[thinking=true,context=200k,effort=medium]",
      "gpt-5.1-codex-max",
      "gpt-5.5-fast",
    ])
      expect(resolvePrice(bundled, id)).not.toBeNull();

    for (const id of [
      "claude-opus-5-5-high",
      "claude-opus-5-5[1m]",
      "claude-opus-5.5",
      "claude-opus-5.5-medium",
      "google-vertex-anthropic/claude-opus-5-5@20261001",
    ])
      expect(resolvePrice(bundled, id)).toEqual(opus);

    expect(resolvePrice(bundled, "daybreak-blue")).toEqual(daybreak);
    expect(resolvePrice(bundled, "gemini-pro-orchestrator-neon")).toBeNull();
    expect(resolvePrice(bundled, "composer-2.5[fast=true]")).toBeNull();
    expect(resolvePrice(bundled, "auto-smart[optimize_for=balanced]")).toBeNull();
  });

  test("catalogue audit fails when a catalogue Model loses its price or an allowlisted one gains one", () => {
    const bundled = bundledPrices();
    const { "gemini-4-neon": _dropped, ...withoutNeon } = bundled.models;
    const droppedTable = new PriceTable({ fetchedAt: bundled.fetchedAt, models: withoutNeon });

    expect(auditCataloguePrices(droppedTable).missing).toContain("gemini-4-neon");

    const fakeRate = new Rates({
      input: M,
      output: M,
      cacheRead: 0,
      cacheWrite: 0,
      cacheWrite1h: 0,
    });

    const pricedOrchestrator = new PriceTable({
      fetchedAt: bundled.fetchedAt,
      models: {
        ...bundled.models,
        "gemini-pro-orchestrator": new ModelPrice({
          base: fakeRate,
          longContext: null,
          fast: null,
          source: "models.dev",
        }),
      },
    });

    expect(auditCataloguePrices(pricedOrchestrator).newlyPriced).toContain(
      "gemini-pro-orchestrator"
    );
  });
});

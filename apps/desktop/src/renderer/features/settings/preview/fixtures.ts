/**
 * Worst-case Usage for the break-UI pass (ENG-499): 90 days of a heavy user on four Harnesses
 * and eighteen Models (long provider-prefixed names, billions of tokens, five-figure costs), one
 * Harness with one tiny bucket, and none. Plan limits include a Model-scoped weekly window.
 */
import type { HostDefaults } from "../model/constellationDefaults.ts";
import { PlanLimit, SessionId, UsageStreamItem } from "@polaris/protocol";
import type { UsageQueryView } from "../../../../shared/api.ts";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const hourAgo = (hours: number) => {
  const d = new Date(Date.now() - hours * 3_600_000);

  d.setUTCMinutes(0, 0, 0);

  return d.toISOString();
};

const tokens = (n: number) => ({
  input: Math.round(n * 0.1),
  cacheRead: Math.round(n * 0.75),
  cacheWrite: Math.round(n * 0.05),
  output: Math.round(n * 0.1),
  reasoning: 0,
  cacheWrite1h: 0,
});

/** Harness, Model and tokens per day: the first is just under a billion a day, to round at a unit. */
const MODELS: ReadonlyArray<readonly [string, string, number]> = [
  ["claude", "claude-opus-5-5", 999_960_000],
  ["claude", "claude-sonnet-5-5", 412_000_000],
  ["claude", "claude-haiku-5-5", 38_400_000],
  ["claude", "claude-opus-4-1-20250805", 9_995_000],
  ["claude", "claude-sonnet-4-5-20250929[1m]", 999_600],
  ["codex", "gpt-6.1-sol", 640_000_000],
  ["codex", "gpt-6.1-sol-codex-max-high-reasoning-preview", 88_000_000],
  ["codex", "gpt-5.3-codex-mini", 4_100_000],
  ["opencode", "openrouter/qwen/qwen3-coder-480b-a35b-instruct:free", 52_000_000],
  ["opencode", "anthropic/claude-sonnet-5-5", 21_000_000],
  ["opencode", "ollama/mellum2-12b-a2.5b:q4_k_m", 3_300_000],
  ["opencode", "google-vertex-anthropic/claude-opus-5-5@20261001", 990],
  ["antigravity", "gemini-4-neon-high", 140_000_000],
  ["antigravity", "gemini-4-carbon-low", 9_000_000],
  ["claude", "claude-3-7-sonnet-latest", 1],
  ["codex", "o4-mini-deep-research-2026-06-26", 999],
  ["opencode", "deepseek/deepseek-v4-reasoner", 61_000_000],
  ["antigravity", "gemini-4-hydrogen-xhigh", 0],
];

const DAYS = 90;

/** Every Model on every day, half of it in Polaris sessions. */
const HEAVY_BUCKETS = MODELS.flatMap(([harness, model, perDay], m) =>
  Array.from({ length: DAYS }, (_, d) => ({
    hour: hourAgo(d * 24 + (m % 6)),
    harness,
    model,
    sessionId: SessionId.make(d % 2 === 0 ? `ses-${m}-${d}` : `outside-${m}-${d}`),
    tokens: tokens(perDay),
    reportedCost: null,
    longContext: [],
  }))
);

/** $/Mtok, so the Opus rows reach five figures over the range; Antigravity CLI has no price. */
const RATE = new Map([
  ["claude", 3.1],
  ["codex", 1.4],
  ["opencode", 0.9],
]);

export const HEAVY: UsageQueryView = {
  report: { buckets: HEAVY_BUCKETS, indexedAt: ago(1), indexing: false, codexbarFound: false },
  estimates: HEAVY_BUCKETS.map((b) => {
    const n = b.tokens.input + b.tokens.cacheRead + b.tokens.cacheWrite + b.tokens.output;
    const rate = RATE.get(b.harness);

    return rate === undefined
      ? { estimatedUsd: 0, unpricedTokens: n }
      : { estimatedUsd: (n / 1_000_000) * rate, unpricedTokens: 0 };
  }),
  pricesFetchedAt: ago(60),
};

/** HEAVY's Codex buckets alone: a second Host for `usage-hosts`. */
export const CODEX_ONLY: UsageQueryView = {
  ...HEAVY,
  report: {
    ...HEAVY.report,
    buckets: HEAVY.report.buckets.filter((b) => b.harness === "codex"),
  },
  estimates: HEAVY.estimates.filter((_, i) => HEAVY.report.buckets[i]?.harness === "codex"),
};

/** One Harness, one Model, one bucket of a single token. */
export const ONE: UsageQueryView = {
  report: {
    buckets: [
      {
        hour: hourAgo(2),
        harness: "claude",
        model: "claude-haiku-5-5",
        sessionId: SessionId.make("ses-one"),
        tokens: { ...tokens(0), output: 1 },
        reportedCost: null,
        longContext: [],
      },
    ],
    indexedAt: ago(1),
    indexing: false,
    codexbarFound: false,
  },
  estimates: [{ estimatedUsd: 0.000_004, unpricedTokens: 0 }],
  pricesFetchedAt: ago(60),
};

export const EMPTY: UsageQueryView = {
  report: { buckets: [], indexedAt: ago(1), indexing: false, codexbarFound: false },
  estimates: [],
  pricesFetchedAt: ago(60),
};

const limit = (patch: Partial<PlanLimit> & Pick<PlanLimit, "kind"> & { harness: string }) =>
  UsageStreamItem.cases.PlanLimitChanged.make({
    limit: PlanLimit.make({
      provider: patch.harness,
      account: null,
      source: "harness",
      scope: null,
      windowMinutes: null,
      usedPercent: null,
      status: "ok",
      resetsAt: null,
      observedAt: ago(3),
      plan: null,
      ...patch,
    }),
  });

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

/** Claude Max with three windows (one Model-scoped), Codex reached, OpenCode with only a status. */
export const LIMITS = [
  limit({
    harness: "claude",
    kind: "five-hour",
    windowMinutes: 300,
    usedPercent: 99.6,
    status: "warning",
    resetsAt: inHours(0.2),
    plan: "max-20x-enterprise-annual",
  }),
  limit({
    harness: "claude",
    kind: "weekly",
    windowMinutes: 10_080,
    usedPercent: 142,
    status: "reached",
    resetsAt: inHours(150),
    plan: "max-20x-enterprise-annual",
    weeklyPerSession: 0.31,
  }),
  limit({
    harness: "claude",
    kind: "weekly",
    scope: "claude-opus-5-5-20261001-long-context",
    windowMinutes: 10_080,
    usedPercent: 0,
    resetsAt: inHours(150),
    plan: "max-20x-enterprise-annual",
  }),
  limit({
    harness: "codex",
    kind: "five-hour",
    windowMinutes: 300,
    usedPercent: 100,
    status: "reached",
    resetsAt: inHours(4.9),
    plan: "pro",
  }),
  limit({
    harness: "opencode",
    kind: "requests-per-day",
    status: "warning",
    observedAt: ago(9_000),
  }),
];

const reading = (patch: Partial<PlanLimit> & Pick<PlanLimit, "provider" | "kind">) =>
  UsageStreamItem.cases.PlanLimitChanged.make({
    limit: PlanLimit.make({
      harness: null,
      account: null,
      source: "codexbar",
      scope: null,
      windowMinutes: null,
      usedPercent: null,
      status: "ok",
      resetsAt: null,
      observedAt: ago(2),
      plan: null,
      ...patch,
    }),
  });

const FIVE_HOUR = { kind: "five-hour", windowMinutes: 300 } as const;

const WEEKLY = { kind: "weekly", windowMinutes: 10_080 } as const;

/**
 * `usage-sources`: the Host with CodexBar reads six providers through it, a Claude Ultra account
 * (weekly only) and one Codex account among them; the Host without it reports a Claude Max and
 * another Codex account.
 */
export const SOURCES_WITH_CODEXBAR = [
  // Claude Ultra has no 5-hour window: one weekly lane, no "full 5-hour windows" caption.
  reading({
    provider: "claude",
    harness: "claude",
    account: "acct-u",
    ...WEEKLY,
    usedPercent: 34,
    resetsAt: inHours(90),
    plan: "ultra",
    weeklyPerSession: 6,
  }),
  reading({
    provider: "codex",
    harness: "codex",
    account: "acct-a",
    ...FIVE_HOUR,
    usedPercent: 62,
    resetsAt: inHours(1.2),
    plan: "plus",
  }),
  reading({
    provider: "codex",
    harness: "codex",
    account: "acct-a",
    ...WEEKLY,
    usedPercent: 41,
    resetsAt: inHours(70),
    plan: "plus",
  }),
  reading({
    provider: "cursor",
    harness: "cursor",
    kind: "monthly",
    usedPercent: 30,
    resetsAt: inHours(300),
    plan: "pro",
  }),
  reading({
    provider: "copilot",
    harness: "copilot",
    kind: "premium-requests",
    usedPercent: 55,
    resetsAt: inHours(410),
  }),
  reading({
    provider: "z-ai",
    ...FIVE_HOUR,
    usedPercent: 12,
    resetsAt: inHours(3.5),
    plan: "lite",
  }),
  reading({ provider: "openrouter", kind: "credits", usedPercent: 70 }),
];

export const SOURCES_WITHOUT_CODEXBAR = [
  reading({
    provider: "claude",
    harness: "claude",
    source: "harness",
    account: "acct-c",
    ...WEEKLY,
    usedPercent: 21,
    resetsAt: inHours(90),
    plan: "max",
    weeklyPerSession: 9,
  }),
  reading({
    provider: "claude",
    harness: "claude",
    source: "harness",
    account: "acct-c",
    ...FIVE_HOUR,
    usedPercent: 44,
    resetsAt: inHours(2.4),
    plan: "max",
    observedAt: ago(1),
  }),
  reading({
    provider: "codex",
    harness: "codex",
    source: "harness",
    account: "acct-b",
    ...FIVE_HOUR,
    usedPercent: 20,
    resetsAt: inHours(3),
    plan: "pro",
  }),
  reading({
    provider: "codex",
    harness: "codex",
    source: "harness",
    account: "acct-b",
    ...WEEKLY,
    usedPercent: 8,
    resetsAt: inHours(120),
    plan: "pro",
  }),
];

export const WITH_CODEXBAR: UsageQueryView = {
  ...HEAVY,
  report: { ...HEAVY.report, codexbarFound: true },
};

/** `constellations`: what an agent set on one Host, and another Host that differs. */
export const WORKER_DEFAULTS: HostDefaults = {
  backend: { harness: "fx", model: "gpt-6.2-sol", effort: "medium", serviceTier: "priority" },
  ui: { harness: "claude", model: "claude-opus-5-6" },
  defaults: { harness: "antigravity", model: "gemini-4-neon-medium" },
  inspector: null,
};

export const OTHER_WORKER_DEFAULTS: HostDefaults = {
  backend: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
  ui: null,
  defaults: null,
  inspector: { harness: "claude" },
  navigator: true,
  navigatorLead: { harness: "codex", model: "gpt-6.2-sol", effort: "high" },
};

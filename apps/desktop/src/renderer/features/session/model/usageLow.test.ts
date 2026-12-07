import { describe, expect, test } from "bun:test";
import {
  dismissUsage,
  liveDismissals,
  scopeCovers,
  type UsageLowInput,
  usageLow,
  usageMayRunLow,
} from "./usageLow.ts";

type Limit = UsageLowInput["limits"][number];

const limit = (patch: Partial<Limit>): Limit => ({
  provider: "claude",
  account: null,
  source: "harness",
  harness: "claude",
  kind: "five-hour",
  scope: null,
  windowMinutes: 300,
  usedPercent: 40,
  status: "ok",
  resetsAt: "2026-12-07T12:00:00.000Z",
  observedAt: "2026-12-07T09:00:00.000Z",
  plan: "max",
  weeklyPerSession: null,
  ...patch,
});

const NOW = Date.parse("2026-12-07T10:00:00.000Z");

const input = (
  limits: ReadonlyArray<Limit>,
  patch: Partial<UsageLowInput> = {}
): UsageLowInput => ({
  limits,
  hostKey: "studio",
  harness: "claude",
  model: "claude-opus-5-5",
  dismissed: [],
  now: NOW,
  ...patch,
});

const low = (limits: ReadonlyArray<Limit>, patch: Partial<UsageLowInput> = {}) =>
  usageLow(input(limits, patch));

const shownOn = (limits: ReadonlyArray<Limit>, patch: Partial<UsageLowInput> = {}) => {
  const shown = low(limits, patch);

  if (shown === null) throw new Error("expected a window running low");

  return shown;
};

describe("usage running low", () => {
  test("shows at 10% left or less, not above", () => {
    expect(low([limit({ usedPercent: 89.9 })])).toBeNull();
    expect(low([limit({ usedPercent: 90 })])?.left).toBe(10);
    expect(low([limit({ usedPercent: 97 })])?.left).toBe(3);
  });

  test("shows on the Harness's warning or reached status whatever the percent", () => {
    expect(low([limit({ usedPercent: 60, status: "warning" })])?.reached).toBe(false);
    expect(low([limit({ usedPercent: null, status: "warning" })])?.left).toBeNull();
    expect(low([limit({ usedPercent: 60, status: "reached" })])?.reached).toBe(true);
    expect(low([limit({ usedPercent: 100 })])?.reached).toBe(true);
  });

  test("ignores another Harness's windows", () => {
    expect(low([limit({ harness: "codex", usedPercent: 99 })])).toBeNull();
  });

  test("counts a scoped window only when it covers the session's Model", () => {
    const opus = limit({ kind: "weekly", scope: "Opus", usedPercent: 95 });

    expect(low([opus])?.limit.scope).toBe("Opus");
    expect(low([opus], { model: "opus" })?.limit.scope).toBe("Opus");
    expect(low([opus], { model: "claude-sonnet-5" })).toBeNull();
    expect(low([opus], { model: null })).toBeNull();
  });

  test("a reached window first, then measured readings by what's left, then status-only", () => {
    const statusOnly = limit({
      kind: "weekly",
      scope: "Opus",
      usedPercent: null,
      status: "warning",
    });

    const fiveHour = limit({ usedPercent: 92 });
    const weekly = limit({ kind: "weekly", usedPercent: 96 });
    const reached = limit({ kind: "weekly", scope: "Opus", usedPercent: 80, status: "reached" });

    expect(low([fiveHour, weekly])?.limit.kind).toBe("weekly");
    expect(low([statusOnly, fiveHour])?.limit.kind).toBe("five-hour");
    expect(low([statusOnly, limit({ usedPercent: 60, status: "warning" })])?.left).toBeNull();
    expect(low([fiveHour, weekly, reached])?.limit.scope).toBe("Opus");
  });

  test("reads a window whose reset has passed as reset", () => {
    const stale = limit({
      usedPercent: 100,
      status: "reached",
      resetsAt: "2026-12-07T09:59:00.000Z",
    });

    expect(low([stale])).toBeNull();
    expect(low([stale, limit({ kind: "weekly", usedPercent: 95 })])?.limit.kind).toBe("weekly");
    expect(low([limit({ usedPercent: 95, resetsAt: null })])?.left).toBe(5);
  });
});

describe("closing the usage notice", () => {
  test("holds until less is left or the limit is reached", () => {
    const dismissed = dismissUsage([], shownOn([limit({ usedPercent: 92 })]));

    expect(low([limit({ usedPercent: 92 })], { dismissed })).toBeNull();
    expect(low([limit({ usedPercent: 93 })], { dismissed })?.left).toBe(7);
    expect(low([limit({ usedPercent: 100 })], { dismissed })?.reached).toBe(true);
  });

  test("steps aside for the next window low", () => {
    const fiveHour = limit({ usedPercent: 93 });
    const weekly = limit({ kind: "weekly", usedPercent: 92 });
    const dismissed = dismissUsage([], shownOn([fiveHour, weekly]));

    expect(low([fiveHour, weekly], { dismissed })?.limit.kind).toBe("weekly");
  });

  test("is one Host's and one Harness's: Codex's 5-hour still shows", () => {
    const dismissed = dismissUsage([], shownOn([limit({ usedPercent: 95 })]));
    const codex = [limit({ harness: "codex", usedPercent: 95 })];

    expect(low(codex, { harness: "codex", model: "gpt-6.1-sol", dismissed })?.left).toBe(5);
    expect(low([limit({ usedPercent: 95 })], { hostKey: "pi", dismissed })?.left).toBe(5);
  });

  test("lasts until the window's known reset: a reading after it shows again", () => {
    const dismissed = dismissUsage([], shownOn([limit({ usedPercent: 95 })]));
    const same = [limit({ usedPercent: 95, resetsAt: "2026-12-07T12:01:00.000Z" })];
    const next = [limit({ usedPercent: 95, resetsAt: "2026-12-07T17:00:00.000Z" })];

    expect(low(same, { dismissed, now: Date.parse("2026-12-07T11:59:00.000Z") })).toBeNull();
    expect(low(next, { dismissed, now: Date.parse("2026-12-07T12:00:00.000Z") })?.left).toBe(5);
  });

  test("with no known reset, holds while the window stays low and is forgotten once it recovers", () => {
    const noReset = (usedPercent: number) => [limit({ usedPercent, resetsAt: null })];
    const dismissed = dismissUsage([], shownOn(noReset(95)));
    const afterRecovery = liveDismissals(input(noReset(40), { dismissed }));

    expect(liveDismissals(input(noReset(96), { dismissed }))).toEqual(dismissed);
    expect(afterRecovery).toEqual([]);
    expect(low(noReset(95), { dismissed: afterRecovery })?.left).toBe(5);
  });

  test("is forgotten once its reset passes", () => {
    const dismissed = dismissUsage([], shownOn([limit({ usedPercent: 95 })]));
    const at = (now: number) => input([limit({ usedPercent: 95 })], { dismissed, now });

    expect(liveDismissals(at(NOW))).toEqual(dismissed);
    expect(liveDismissals(at(Date.parse("2026-12-07T12:00:00.000Z")))).toEqual([]);
  });
});

describe("the clock usage low reads", () => {
  test("runs only while some window of this Harness is low", () => {
    const on = (limits: ReadonlyArray<Limit>) =>
      usageMayRunLow({ limits, hostKey: "studio", harness: "claude", model: "claude-opus-5-5" });

    expect(on([limit({ usedPercent: 40 })])).toBe(false);
    expect(on([limit({ harness: "codex", usedPercent: 99 })])).toBe(false);
    expect(on([limit({ usedPercent: 95 })])).toBe(true);
  });
});

// Scopes as the Harnesses name them: Claude's `model_scoped` display names (limits/claude.test.ts),
// Codex's `limitName` (limits/codex.test.ts:92), agy's quota groups (from the RV-U2 review).
describe("a scope covering a Model", () => {
  test.each([
    ["Fable", "claude-fable-5-1", true],
    ["Opus", "claude-opus-5-5", true],
    ["Opus", "opus", true],
    ["Opus 5.5", "opus", true],
    ["Opus 5.5", "claude-opus-5-5", true],
    ["Opus 5.5", "claude-opus-5", false],
    ["Sonnet 5.5", "claude-sonnet-5-5-20261001", true],
    ["Sonnet 5", "claude-sonnet-5-5-20261001", false],
    ["GPT-5.3 Spark", "gpt-5.3-codex-spark", true],
    ["GPT-5.3 Spark", "gpt-5.3-codex", false],
    ["GPT-6.1-Sol", "gpt-6.1-sol", true],
    ["Gemini Models", "gemini-4-neon", true],
    ["Claude and GPT models", "claude-opus-5-5", true],
    ["Claude and GPT models", "gpt-6.2-astra", true],
    ["Claude and GPT models", "gemini-4-neon", false],
    ["GPT-5", "gpt-5.5", false],
    ["GPT-5", "gpt-5-codex", true],
    ["GPT-6.1-Sol", "gpt-6.1", false],
    ["Opus", "claude-opusplan", false],
    ["Models", "claude-opus-5-5", false],
  ])("%p covers %p: %p", (scope, model, covered) => {
    expect(scopeCovers(scope, model)).toBe(covered);
  });
});

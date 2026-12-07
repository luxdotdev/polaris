import { describe, expect, test } from "bun:test";
import { dismissUsage, type UsageLowInput, scopeCovers, usageLow } from "./usageLow.ts";

type Limit = UsageLowInput["limits"][number];

const limit = (patch: Partial<Limit>): Limit => ({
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

const low = (limits: ReadonlyArray<Limit>, patch: Partial<UsageLowInput> = {}) =>
  usageLow({
    limits,
    harness: "claude",
    model: "claude-opus-5-5",
    dismissed: [],
    now: Date.parse("2026-12-07T10:00:00.000Z"),
    ...patch,
  });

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

  test("picks the window nearest its limit, a reached one first", () => {
    const fiveHour = limit({ usedPercent: 92 });
    const weekly = limit({ kind: "weekly", usedPercent: 96 });
    const reached = limit({ kind: "weekly", scope: "Opus", usedPercent: 80, status: "reached" });

    expect(low([fiveHour, weekly])?.limit.kind).toBe("weekly");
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

  test("once closed, returns only when less is left or the limit is reached", () => {
    const shown = low([limit({ usedPercent: 92 })]);

    if (shown === null) throw new Error("expected the five-hour window");
    const dismissed = dismissUsage([], shown);

    expect(low([limit({ usedPercent: 92 })], { dismissed })).toBeNull();
    expect(low([limit({ usedPercent: 93 })], { dismissed })?.left).toBe(7);
    expect(low([limit({ usedPercent: 100 })], { dismissed })?.reached).toBe(true);
  });

  test("a closed window steps aside for the next one low", () => {
    const fiveHour = limit({ usedPercent: 93 });
    const weekly = limit({ kind: "weekly", usedPercent: 92 });
    const shown = low([fiveHour, weekly]);

    if (shown === null) throw new Error("expected the five-hour window");

    expect(shown.limit.kind).toBe("five-hour");
    expect(low([fiveHour, weekly], { dismissed: dismissUsage([], shown) })?.limit.kind).toBe(
      "weekly"
    );
  });

  test("a close lasts one cycle: the next reset's warning shows again", () => {
    const shown = low([limit({ usedPercent: 95 })]);

    if (shown === null) throw new Error("expected the five-hour window");
    const dismissed = dismissUsage([], shown);
    const next = limit({ usedPercent: 95, resetsAt: "2026-12-07T17:00:00.000Z" });

    expect(
      low([limit({ usedPercent: 95, resetsAt: "2026-12-07T12:01:00.000Z" })], { dismissed })
    ).toBeNull();
    expect(low([next], { dismissed })?.left).toBe(5);
  });
});

describe("a scope covering a Model", () => {
  test.each([
    ["Opus", "claude-opus-5-5", true],
    ["Opus", "opus", true],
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

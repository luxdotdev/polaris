import { describe, expect, test } from "bun:test";
import { type UsageLowInput, scopeCovers, usageLow } from "./usageLow.ts";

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
  usageLow({ limits, harness: "claude", model: "claude-opus-5-5", dismissed: null, ...patch });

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

  test("once closed, returns only when less is left or the limit is reached", () => {
    const at = (used: number) => [limit({ usedPercent: used })];
    const dismissed = { key: "five-hour\u0000", left: 8 };

    expect(low(at(92), { dismissed })).toBeNull();
    expect(low(at(93), { dismissed })?.left).toBe(7);
    expect(low(at(100), { dismissed })?.reached).toBe(true);
    expect(low([limit({ kind: "weekly", usedPercent: 92 })], { dismissed })?.left).toBe(8);
  });
});

describe("a scope covering a Model", () => {
  test("matches the scope's words in order inside the Model id", () => {
    expect(scopeCovers("Opus", "claude-opus-5-5")).toBe(true);
    expect(scopeCovers("GPT-6.1-Sol", "gpt-6.1-sol")).toBe(true);
    expect(scopeCovers("GPT-6.1-Sol", "gpt-6.1")).toBe(false);
    expect(scopeCovers("Opus", "claude-opusplan")).toBe(false);
  });
});

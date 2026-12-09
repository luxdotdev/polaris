import { beforeEach, describe, expect, test } from "bun:test";
import type { UsageLowInput } from "../model/usageLow.ts";
import { closeUsage, pruneUsageCloses, resetUsageCloses, shownUsage } from "./useUsageLow.ts";

type Limit = UsageLowInput["limits"][number];

const limit = (patch: Partial<Limit>): Limit => ({
  provider: "claude",
  account: null,
  source: "harness",
  harness: "claude",
  kind: "weekly",
  scope: null,
  windowMinutes: 10_080,
  usedPercent: 95,
  status: "ok",
  resetsAt: null,
  observedAt: "2026-12-07T09:00:00.000Z",
  plan: "max",
  weeklyPerSession: null,
  ...patch,
});

const NOW = Date.parse("2026-12-07T10:00:00.000Z");

const studio = [limit({}), limit({ provider: "codex", harness: "codex", usedPercent: 30 })];

const pi = [limit({ usedPercent: 20 })];

const claude = { limits: studio, hostKey: "studio", harness: "claude", model: "opus", now: NOW };

/** What the composer does on each render of a view: prune, then read the notice. */
const visit = (view: Omit<UsageLowInput, "dismissed">) => {
  pruneUsageCloses(view);

  return shownUsage(view);
};

beforeEach(resetUsageCloses);

describe("a closed usage notice across sessions", () => {
  test("stays closed after switching Model, Harness and Host and coming back", () => {
    const shown = visit(claude);

    if (shown === null) throw new Error("expected the weekly window low");
    closeUsage(shown, "studio");

    expect(visit(claude)).toBeNull();
    visit({ ...claude, model: "claude-sonnet-5-5" });
    visit({ ...claude, harness: "codex", model: "gpt-6.2-sol" });
    visit({ ...claude, limits: pi, hostKey: "pi" });
    expect(visit(claude)).toBeNull();
  });

  test("with no known reset, is forgotten once this Host's reading recovers, then shows again", () => {
    const shown = visit(claude);

    if (shown === null) throw new Error("expected the weekly window low");
    closeUsage(shown, "studio");
    visit({ ...claude, harness: "codex", limits: [limit({ usedPercent: 50 })] });

    expect(visit(claude)?.left).toBe(5);
  });
});

describe("a close with no known reset", () => {
  test("outlives the window expiring: only a reading showing recovery ends it", () => {
    const shown = visit(claude);

    if (shown === null) throw new Error("expected the weekly window low");
    closeUsage(shown, "studio");
    visit({ ...claude, limits: [limit({ resetsAt: "2026-12-07T09:30:00.000Z" })] });

    expect(visit(claude)).toBeNull();
    visit({ ...claude, limits: [limit({ usedPercent: 50 })] });
    expect(visit(claude)?.left).toBe(5);
  });
});

describe("a close with a known reset", () => {
  test("lasts until that reset, even when less is left before it", () => {
    const resetsAt = "2026-12-07T12:00:00.000Z";
    const at = (usedPercent: number) => ({ ...claude, limits: [limit({ usedPercent, resetsAt })] });
    const shown = visit(at(92));

    if (shown === null) throw new Error("expected the weekly window low");
    closeUsage(shown, "studio");

    expect(visit(at(97))).toBeNull();
    expect(visit(at(100))?.reached).toBe(true);
  });

  test("lasts until that reset, even when a reading above the threshold comes in between", () => {
    const resetsAt = "2026-12-07T12:00:00.000Z";
    const at = (usedPercent: number) => ({ ...claude, limits: [limit({ usedPercent, resetsAt })] });
    const shown = visit(at(95));

    if (shown === null) throw new Error("expected the weekly window low");
    closeUsage(shown, "studio");
    visit(at(85));

    expect(visit(at(95))).toBeNull();
    expect(visit({ ...at(95), now: Date.parse(resetsAt) - 1 })).toBeNull();
  });
});

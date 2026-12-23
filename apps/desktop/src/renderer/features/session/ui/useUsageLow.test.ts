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

const claude = { plans: [], hostKey: "studio", harness: "claude", model: "opus", now: NOW };

/** What the composer does on each render of a view: prune, then read the notice. */
const visit = (view: Omit<UsageLowInput, "dismissed">) => {
  pruneUsageCloses(view);

  return shownUsage(view);
};

beforeEach(resetUsageCloses);

describe("a close with a known reset", () => {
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

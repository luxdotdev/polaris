import { expect, test } from "bun:test";
import { Schema } from "effect";
import { fromUsageLimits, OpenCodeUsageLimits } from "./opencode.ts";

const decode = Schema.decodeUnknownSync(OpenCodeUsageLimits);

const AT = "2026-12-01T12:00:00.000Z";

test("OpenCode Go's meters become a five-hour, a weekly and a monthly Plan Limit", () => {
  const limits = fromUsageLimits(
    decode({
      workspace: { id: "wrk_1", usageURL: "https://opencode.ai/workspace/wrk_1/usage" },
      go: {
        rolling: { percent: 41.5, limited: false, resetsAt: 1_796_140_800_000 },
        weekly: { percent: 100, limited: true, resetsAt: 1_796_601_600_000 },
        monthly: { percent: 12, limited: false, resetsAt: 0 },
      },
      budgets: [{ id: "bud_1", limit: 20, spent: 3 }],
    }),
    AT
  );

  expect(limits.map((l) => [l.kind, l.windowMinutes, l.usedPercent, l.status, l.resetsAt])).toEqual(
    [
      ["five-hour", 300, 41.5, "ok", "2026-12-01T16:00:00.000Z"],
      ["weekly", 10_080, 100, "reached", "2026-12-07T00:00:00.000Z"],
      ["monthly", null, 12, "ok", null],
    ]
  );
  expect(limits.every((l) => l.harness === "opencode" && l.scope === null && l.plan === "go")).toBe(
    true
  );
  expect(limits.every((l) => l.observedAt === AT)).toBe(true);
});

test("a workspace without Go has budgets, which are spend and not Plan Limits", () => {
  expect(fromUsageLimits(decode({ workspace: { id: "wrk_1" }, budgets: [] }), AT)).toEqual([]);
});

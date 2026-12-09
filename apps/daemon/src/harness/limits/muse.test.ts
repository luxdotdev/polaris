import { expect, test } from "bun:test";
import sample from "./fixtures/muse-usage.json";
import { musePlanLimits } from "./muse.ts";

test("Muse reports both allowance windows, capping a reached meter at 100", () => {
  expect(musePlanLimits(JSON.stringify(sample))).toMatchObject([
    {
      provider: "muse",
      harness: "muse",
      account: null,
      scope: null,
      kind: "five-hour",
      windowMinutes: null,
      usedPercent: 100,
      status: "reached",
      plan: "Everyday",
      observedAt: "2026-12-09T20:34:47.323Z",
      resetsAt: "2026-12-09T20:57:29.000Z",
    },
    {
      kind: "weekly",
      windowMinutes: 10_080,
      usedPercent: 35,
      status: "ok",
      plan: "Everyday",
      observedAt: "2026-12-09T20:34:47.323Z",
      resetsAt: "2026-12-14T00:00:00.000Z",
    },
  ]);
});

test.each([
  ["Muse Code Usage", "Muse Code Usage"],
  ["Team", "Team"],
])("Muse maps plan label %s to %s", (tier, plan) => {
  const stdout = JSON.stringify({ ...sample, allowance: { ...sample.allowance, tier } });
  expect(musePlanLimits(stdout).map((limit) => limit.plan)).toEqual([plan, plan]);
});

test.each([
  ["an unknown version", JSON.stringify({ ...sample, schemaVersion: 2 })],
  ["no allowance", JSON.stringify({ ...sample, allowance: null })],
  [
    "a partial allowance",
    JSON.stringify({ ...sample, allowance: { ...sample.allowance, window: null } }),
  ],
  [
    "a bad observation time",
    JSON.stringify({ ...sample, allowance: { ...sample.allowance, asOfMs: 9e15 } }),
  ],
  ["a non-JSON answer", "please sign in"],
])("Muse reports nothing for %s", (_label, stdout) => {
  expect(musePlanLimits(stdout)).toEqual([]);
});

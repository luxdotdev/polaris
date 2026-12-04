import { expect, test } from "bun:test";
import { fixtureSweeps, fixtureVulnerabilities } from "../preview/records.ts";
import { fixedCallout, history } from "./history.ts";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");

const sweeps = fixtureSweeps(NOW);

const reset = fixtureVulnerabilities(NOW).find((v) => v.id === "V-2");

test("a Fixed record's history names the re-check that didn't count and why, and the one that did", () => {
  if (reset === undefined) throw new Error("fixture V-2 is missing");

  expect(history(reset, sweeps).map((e) => [e.title, e.detail])).toEqual([
    ["Found by S1 · Sign-in and sessions", "codex · gpt-6.1"],
    ["Fix recorded · reset links expire after 30 minutes", "codex · gpt-6.1 · 7c2d1e4"],
    ["S5 no longer finds it · doesn't count", "codex · gpt-6.1, the same model as the fix"],
    ["S6 no longer finds it · Fixed", "claude · opus-5.5 · Re-check fixed and open"],
  ]);
});

test("Fixed's callout says the confirming sweep ran on another harness than the fix", () => {
  if (reset === undefined) throw new Error("fixture V-2 is missing");

  expect(fixedCallout(reset, sweeps)).toEqual({
    title: "Fixed: S6 no longer finds it",
    why: "S6 ran on claude · opus-5.5, a different harness from the fix's codex · gpt-6.1, so its re-check counts.",
  });
});

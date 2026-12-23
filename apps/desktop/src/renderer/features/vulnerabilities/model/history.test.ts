import { expect, test } from "bun:test";
import { SweepCredit, SweepId } from "@polaris/protocol";
import {
  fixtureSweeps,
  fixtureVulnerabilities,
  patchSweep,
  patchVulnerability,
} from "../preview/records.ts";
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

test("a fix confirmed, found again, fixed and confirmed again keeps both confirmations as counted", () => {
  if (reset === undefined) throw new Error("fixture V-2 is missing");

  const at = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
  const [s1] = sweeps;

  if (s1 === undefined) throw new Error("fixture S1 is missing");

  const confirm = (n: number, h: number, harness: "claude" | "codex") =>
    patchSweep(s1, {
      id: SweepId.make(`S-${n}`),
      harness,
      scope: `Re-check ${n}`,
      found: [],
      noLongerFound: [reset.id],
      fixed: [reset.id],
      startedAt: at(h + 0.5),
      endedAt: at(h),
    });

  const refind = patchSweep(s1, {
    id: SweepId.make("S-3"),
    scope: "Found again",
    found: [reset.id],
    noLongerFound: [],
    fixed: [],
    startedAt: at(30.5),
    endedAt: at(30),
  });

  const cycles = [confirm(2, 40, "claude"), refind, confirm(4, 10, "claude")];

  const v = patchVulnerability(reset, {
    credits: [
      ...reset.credits,
      new SweepCredit({ sweepId: refind.id, severity: "high", at: at(30) }),
    ],
    fixedBy: SweepId.make("S-4"),
  });

  // The fix is a day old: after the first confirmation and the find that reopened it.
  expect(history(v, cycles).map((e) => e.title)).toEqual([
    "Found by S1",
    "S2 no longer finds it · Fixed",
    "Found by S3 · Found again",
    "Fix recorded · reset links expire after 30 minutes",
    "S4 no longer finds it · Fixed",
  ]);
});

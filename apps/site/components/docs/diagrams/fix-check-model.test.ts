import {
  checkFix,
  SessionId,
  Sweep,
  SweepCredit,
  SweepId,
  SweepSource,
  Vulnerability,
  VulnerabilityEvidence,
  VulnerabilityFix,
  VulnerabilityId,
  WorkspaceId,
} from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import {
  FIGURE_MODELS,
  type FigureHarness,
  figureVerdict,
  type Runner,
  type SweepTiming,
} from "./fix-check-model";

const AT = "2026-12-04T10:00:00.000Z";

const workspaceId = WorkspaceId.make("parcelbox");

const HARNESSES: readonly FigureHarness[] = ["claude", "codex"];

const runners: readonly Runner[] = HARNESSES.flatMap((harness) =>
  FIGURE_MODELS[harness].map((model) => ({ harness, model }))
);

/** Found by S-1 and fixed after it, or after S-2 when the re-check started before the fix. */
const found = (fix: Runner, timing: SweepTiming) =>
  new Vulnerability({
    id: VulnerabilityId.make("V-7"),
    workspaceId,
    title: "Uploaded HTML is served inline",
    severity: "critical",
    locations: [],
    description: "The file route keeps the uploader's content type.",
    attackScenario: "A signed-out visitor runs script on the origin.",
    suggestedFix: null,
    evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
    cwe: null,
    status: "open",
    dismissal: null,
    proposedDismissal: null,
    fingerprints: [],
    credits: [new SweepCredit({ sweepId: SweepId.make("S-1"), severity: "critical", at: AT })],
    fixes: [
      new VulnerabilityFix({
        sessionId: SessionId.make("fixer"),
        harness: fix.harness,
        model: fix.model,
        commit: null,
        note: null,
        afterSweep: timing === "before" ? 2 : 1,
        at: AT,
      }),
    ],
    fixedBy: null,
    links: [],
    mergedInto: null,
    merged: [],
    recordedAt: AT,
    updatedAt: AT,
  });

const recheck = (sweep: Runner, timing: SweepTiming) => {
  const imported = timing === "imported";

  return new Sweep({
    id: SweepId.make("S-2"),
    workspaceId,
    sessionId: imported ? null : SessionId.make("sweeper"),
    harness: imported ? null : sweep.harness,
    model: imported ? null : sweep.model,
    source: imported
      ? new SweepSource({
          tool: "Semgrep",
          version: null,
          category: null,
          format: "sarif",
          digest: "0",
        })
      : null,
    scope: "api/uploads",
    coverage: null,
    found: [],
    noLongerFound: [],
    fixed: [],
    startedAt: AT,
    endedAt: null,
  });
};

describe("the fix-verification figure", () => {
  const timings: readonly SweepTiming[] = ["after", "before", "imported"];

  for (const timing of timings)
    test(`answers as checkFix for every pick, sweep ${timing}`, () => {
      for (const fix of runners)
        for (const sweep of runners)
          expect(checkFix(found(fix, timing), recheck(sweep, timing))).toBe(
            figureVerdict(fix, sweep, timing)
          );
    });
});

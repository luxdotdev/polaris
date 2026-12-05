import { expect, test } from "bun:test";
import { ConstellationId, TaskId } from "./constellation/domain.ts";
import { SessionId, SweepId, VulnerabilityId, WorkspaceId } from "./ids.ts";
import type { Severity } from "./review.ts";
import { sweepAgreements } from "./sweepAgreement.ts";
import {
  Sweep,
  SweepCredit,
  SweepPairing,
  Vulnerability,
  VulnerabilityEvidence,
} from "./vulnerabilities.ts";

const AT = "2026-12-04T10:00:00.000Z";

const workspaceId = WorkspaceId.make("w1");

const CODEX = { worker: "SR-1", harness: "codex", model: "daybreak-blue" };

const CLAUDE = { worker: "SR-2", harness: "claude", model: "claude-mythos-5-2" };

const sweep = (
  number: number,
  side: typeof CODEX | null,
  change: { readonly running?: boolean; readonly task?: string; readonly pairs?: number } = {}
) =>
  new Sweep({
    id: SweepId.make(`S-${number}`),
    workspaceId,
    sessionId: SessionId.make(`sweeper-${number}`),
    harness: side?.harness ?? "claude",
    model: side?.model ?? null,
    source: null,
    scope: "apps/api",
    coverage: null,
    found: [],
    noLongerFound: [],
    fixed: [],
    startedAt: AT,
    endedAt: change.running === true ? null : AT,
    pairing:
      side === null
        ? null
        : new SweepPairing({
            constellationId: ConstellationId.make("c1"),
            taskId: TaskId.make(change.task ?? "SR"),
            worker: TaskId.make(side.worker),
            harness: side.harness,
            model: side.model,
            pairs: change.pairs ?? 2,
            partitioned: false,
          }),
  });

const found = (
  number: number,
  credits: ReadonlyArray<readonly [sweep: number, severity: Severity]>,
  mergedInto: number | null = null
) =>
  new Vulnerability({
    id: VulnerabilityId.make(`V-${number}`),
    workspaceId,
    title: "SQL injection in the search route",
    severity: "high",
    locations: [],
    description: "",
    attackScenario: "",
    suggestedFix: null,
    evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
    cwe: null,
    status: "open",
    dismissal: null,
    proposedDismissal: null,
    fingerprints: [],
    credits: credits.map(
      ([sweepNumber, severity]) =>
        new SweepCredit({ sweepId: SweepId.make(`S-${sweepNumber}`), severity, at: AT })
    ),
    fixes: [],
    fixedBy: null,
    links: [],
    mergedInto: mergedInto === null ? null : VulnerabilityId.make(`V-${mergedInto}`),
    merged: [],
    recordedAt: AT,
    updatedAt: AT,
  });

const entry = (agreement: ReturnType<typeof sweepAgreements>[number] | undefined, id: string) =>
  agreement?.entries.find((e) => e.vulnerabilityId === id);

test("two finished pairs: found by both, found by one, and a Severity disagreement", () => {
  const [agreement, ...rest] = sweepAgreements(
    [
      found(1, [
        [1, "high"],
        [2, "high"],
      ]),
      found(2, [
        [1, "critical"],
        [2, "medium"],
      ]),
      found(3, [[2, "low"]]),
      // Found by a session's own Sweep only: no part of the comparison.
      found(4, [[3, "critical"]]),
    ],
    [sweep(1, CODEX), sweep(2, CLAUDE), sweep(3, null)]
  );

  expect(rest).toEqual([]);
  expect(agreement).toMatchObject({
    taskId: "SR",
    pairs: 2,
    settled: true,
    foundByAll: 2,
    foundBySome: 1,
    foundPending: 0,
    severityDisagreements: 1,
  });
  expect(agreement?.sides.map((side) => [side.worker, side.harness, side.model])).toEqual([
    ["SR-1", "codex", "daybreak-blue"],
    ["SR-2", "claude", "claude-mythos-5-2"],
  ]);
  expect(agreement?.entries.map((e) => String(e.vulnerabilityId))).toEqual(["V-1", "V-2", "V-3"]);
  expect(entry(agreement, "V-1")).toMatchObject({ found: "all", severityDisagreement: false });
  expect(entry(agreement, "V-2")).toMatchObject({
    found: "all",
    severityDisagreement: true,
    foundBy: [
      { worker: "SR-1", severity: "critical" },
      { worker: "SR-2", severity: "medium" },
    ],
  });
  expect(entry(agreement, "V-3")).toMatchObject({
    found: "some",
    foundBy: [{ worker: "SR-2", severity: "low" }],
    missedBy: ["SR-1"],
    pending: [],
  });
});

test("a pair still sweeping has not missed anything yet", () => {
  const [agreement] = sweepAgreements(
    [found(1, [[1, "high"]])],
    [sweep(1, CODEX), sweep(2, CLAUDE, { running: true })]
  );

  expect(agreement?.settled).toBe(false);
  expect(entry(agreement, "V-1")).toMatchObject({
    found: "pending",
    missedBy: [],
    pending: ["SR-2"],
  });
});

test("a pair that has not started a Sweep keeps a find pending", () => {
  const [agreement] = sweepAgreements([found(1, [[1, "high"]])], [sweep(1, CODEX)]);

  expect(agreement).toMatchObject({ pairs: 2, settled: false, foundPending: 1, foundBySome: 0 });
  expect(agreement?.sides).toHaveLength(1);
});

test("a worker that sweeps again is still one side, with the highest Severity it gave", () => {
  const [agreement] = sweepAgreements(
    [
      found(1, [
        [1, "medium"],
        [3, "high"],
        [2, "high"],
      ]),
      found(2, [[3, "low"]]),
    ],
    [sweep(1, CODEX), sweep(2, CLAUDE), sweep(3, CODEX, { running: true })]
  );

  expect(agreement?.sides[0]).toMatchObject({ sweeps: ["S-1", "S-3"], finished: false });
  expect(entry(agreement, "V-1")).toMatchObject({
    found: "all",
    severityDisagreement: false,
    foundBy: [
      { worker: "SR-1", severity: "high" },
      { worker: "SR-2", severity: "high" },
    ],
  });
  expect(entry(agreement, "V-2")).toMatchObject({ found: "some", missedBy: ["SR-2"] });
});

test("each review Task is compared on its own, and a merged-away record is left out", () => {
  const agreements = sweepAgreements(
    [
      found(1, [
        [1, "high"],
        [2, "high"],
      ]),
      found(2, [[2, "high"]], 1),
      found(3, [[3, "high"]]),
    ],
    [
      sweep(1, CODEX),
      sweep(2, CLAUDE),
      sweep(3, CODEX, { task: "SR2", pairs: 3 }),
      sweep(4, CLAUDE, { task: "SR2", pairs: 3 }),
    ]
  );

  const read = agreements.map((a) => ({
    task: String(a.taskId),
    pairs: a.pairs,
    found: a.entries.map((e) => String(e.vulnerabilityId)),
  }));

  expect(read).toEqual([
    { task: "SR", pairs: 2, found: ["V-1"] },
    { task: "SR2", pairs: 3, found: ["V-3"] },
  ]);
  // Two of SR2's three pairs have swept: the third may still find V-3.
  expect(agreements[1]).toMatchObject({ settled: false, foundPending: 1 });
});

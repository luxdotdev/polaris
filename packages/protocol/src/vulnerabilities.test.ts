import { expect, test } from "bun:test";
import { Schema } from "effect";
import { Actor } from "./extensions.ts";
import { SessionId, SweepId, VulnerabilityId, WorkspaceId } from "./ids.ts";
import type { Severity } from "./review.ts";
import {
  checkFix,
  EvidenceAttachment,
  type FixCheck,
  highestSeverity,
  rankVulnerabilities,
  standingFixes,
  Dismissal,
  Sweep,
  SweepCredit,
  SweepSource,
  Vulnerability,
  VulnerabilityEvidence,
  VulnerabilityFix,
} from "./vulnerabilities.ts";

import { VulnerabilityRowView } from "./vulnerabilityToolView.ts";

const AT = "2026-12-04T10:00:00.000Z";

const workspaceId = WorkspaceId.make("w1");

const credit = (sweep: number, severity: Severity) =>
  new SweepCredit({ sweepId: SweepId.make(`S-${sweep}`), severity, at: AT });

const fix = (harness: string, model: string | null, afterSweep: number) =>
  new VulnerabilityFix({
    sessionId: SessionId.make(`fixer-${harness}`),
    harness,
    model,
    commit: null,
    note: null,
    afterSweep,
    at: AT,
  });

const sweep = (
  number: number,
  harness: string | null,
  model: string | null,
  source: SweepSource | null = null
) =>
  new Sweep({
    id: SweepId.make(`S-${number}`),
    workspaceId,
    sessionId: SessionId.make(`sweeper-${number}`),
    harness,
    model,
    source,
    scope: "api",
    coverage: null,
    found: [],
    noLongerFound: [],
    fixed: [],
    startedAt: AT,
    endedAt: null,
  });

const vulnerability = (
  number: number,
  change: Partial<typeof Vulnerability.Type> = {}
): Vulnerability =>
  new Vulnerability({
    id: VulnerabilityId.make(`V-${number}`),
    workspaceId,
    title: "SQL injection in the search route",
    severity: "high",
    locations: [],
    description: "The query is built by concatenation.",
    attackScenario: "Anyone signed in reads other tenants' rows.",
    suggestedFix: null,
    evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
    cwe: null,
    status: "open",
    dismissal: null,
    proposedDismissal: null,
    fingerprints: [],
    credits: [credit(1, "high")],
    fixes: [],
    fixedBy: null,
    links: [],
    mergedInto: null,
    merged: [],
    recordedAt: AT,
    updatedAt: AT,
    ...change,
  });

test("pre-existing is preserved on the wire without requiring it in older payloads", () => {
  const existing = vulnerability(1, { preExisting: true });
  const encode = Schema.encodeSync(Vulnerability);
  const decode = Schema.decodeUnknownSync(Vulnerability);
  const readRow = Schema.decodeUnknownSync(VulnerabilityRowView);

  const row = {
    id: existing.id,
    title: existing.title,
    severity: existing.severity,
    evidence: "reasoned",
    status: existing.status,
    where: null,
  };

  expect(decode(encode(existing)).preExisting).toBe(true);
  expect(decode(encode(vulnerability(2))).preExisting).toBeUndefined();
  expect(readRow({ ...row, preExisting: true }).preExisting).toBe(true);
  expect(readRow(row).preExisting).toBeUndefined();
});

interface FixCase {
  readonly name: string;
  readonly fixes: ReadonlyArray<VulnerabilityFix>;
  readonly by: Sweep;
  readonly expected: FixCheck;
}

const FIX_CASES: ReadonlyArray<FixCase> = [
  { name: "no fix is recorded", fixes: [], by: sweep(2, "codex", "sol"), expected: "no-fix" },
  {
    name: "the Sweep started before the fix",
    fixes: [fix("claude", "opus", 2)],
    by: sweep(2, "codex", "sol"),
    expected: "not-later",
  },
  {
    name: "the Sweep ran on the fix's Harness and Model",
    fixes: [fix("claude", "opus", 1)],
    by: sweep(2, "claude", "opus"),
    expected: "same-harness-and-model",
  },
  {
    name: "another Harness swept later",
    fixes: [fix("claude", "opus", 1)],
    by: sweep(2, "codex", "opus"),
    expected: "verified",
  },
  {
    name: "another Model swept later",
    fixes: [fix("claude", "claude-opus-5-5", 1)],
    by: sweep(2, "claude", "claude-sonnet-5-5"),
    expected: "verified",
  },
  {
    name: "one of two fixes was made on the Sweep's Harness and Model",
    fixes: [fix("claude", "opus", 1), fix("codex", "sol", 1)],
    by: sweep(2, "codex", "sol"),
    expected: "same-harness-and-model",
  },
  {
    name: "the fix's Model is unknown on the Sweep's Harness",
    fixes: [fix("claude", null, 1)],
    by: sweep(2, "claude", "claude-opus-5-5"),
    expected: "unknown-model",
  },
  {
    name: "two aliases on one Harness can't be told apart",
    fixes: [fix("claude", "opus", 1)],
    by: sweep(2, "claude", "sonnet"),
    expected: "unknown-model",
  },
  {
    name: "one fix is independent and another's Model is unknown",
    fixes: [fix("codex", "gpt-6.1-sol", 1), fix("claude", "default", 1)],
    by: sweep(2, "claude", "claude-opus-5-5"),
    expected: "unknown-model",
  },
  {
    name: "an imported report, later and on another Harness, confirms nothing",
    fixes: [fix("claude", "claude-opus-5-5", 1)],
    by: sweep(
      2,
      null,
      null,
      new SweepSource({
        tool: "Semgrep",
        version: "1.90.0",
        category: null,
        format: "sarif",
        digest: "d1",
      })
    ),
    expected: "imported",
  },
  {
    name: "a fix on the Sweep's Model outranks one of an unknown Model",
    fixes: [fix("claude", null, 1), fix("claude", "claude-opus-5-5", 1)],
    by: sweep(2, "claude", "claude-opus-5-5-20261101"),
    expected: "same-harness-and-model",
  },
];

for (const { name, fixes, by, expected } of FIX_CASES)
  test(`checkFix: ${name}`, () => {
    expect(checkFix(vulnerability(1, { fixes }), by)).toBe(expected);
  });

test("checkFix: a Sweep of the fixer's chain confirms nothing, and its Model is named first", () => {
  const fixed = vulnerability(1, { fixes: [fix("claude", "claude-opus-5-5", 1)] });

  const chained = (harness: "claude" | "codex", model: string, ids: ReadonlyArray<string>) =>
    Schema.decodeUnknownSync(Sweep)({
      ...Schema.encodeSync(Sweep)(sweep(2, harness, model)),
      sameChain: ids,
    });

  expect(checkFix(fixed, chained("codex", "gpt-6.1", ["V-1"]))).toBe("same-chain");
  expect(checkFix(fixed, chained("codex", "gpt-6.1", ["V-2"]))).toBe("verified");
  expect(checkFix(fixed, chained("claude", "claude-opus-5-5", ["V-1"]))).toBe(
    "same-harness-and-model"
  );
});

test("a fix recorded before a Sweep found it again no longer stands", () => {
  const found = vulnerability(1, {
    credits: [credit(1, "high"), credit(3, "high")],
    fixes: [fix("claude", "opus", 1)],
  });

  expect(standingFixes(found)).toEqual([]);
  expect(checkFix(found, sweep(4, "codex", "sol"))).toBe("no-fix");

  const fixedAgain = vulnerability(1, {
    credits: found.credits,
    fixes: [...found.fixes, fix("claude", "opus", 3)],
  });

  expect(checkFix(fixedAgain, sweep(4, "codex", "sol"))).toBe("verified");
});

test("the highest Severity among disagreeing Sweeps ranks", () => {
  expect(highestSeverity([credit(1, "medium"), credit(2, "critical"), credit(3, "low")])).toBe(
    "critical"
  );
  expect(highestSeverity([])).toBeNull();
});

test("Vulnerabilities rank by Severity, then Proved before Reasoned, then the order recorded", () => {
  const proved = VulnerabilityEvidence.cases.Proved.make({
    attachments: [
      EvidenceAttachment.cases.Repro.make({
        command: "curl localhost:3000/search?q=%27",
        output: "500",
      }),
    ],
  });

  const ranked = rankVulnerabilities([
    vulnerability(1, { severity: "medium" }),
    vulnerability(2, { severity: "high" }),
    vulnerability(3, { severity: "high", evidence: proved }),
    vulnerability(4, { severity: "critical" }),
    vulnerability(5, { severity: "high", evidence: proved }),
  ]);

  expect(ranked.map((v) => String(v.id))).toEqual(["V-4", "V-3", "V-5", "V-2", "V-1"]);
});

test("a Sweep and a Dismissal logged before imports decode with no source", () => {
  const { source: _, ...logged } = Schema.encodeSync(Sweep)(sweep(1, "claude", "opus"));

  expect(Schema.decodeUnknownSync(Sweep)(logged).source).toBeNull();

  const { imported: __, ...dismissed } = Schema.encodeSync(Dismissal)(
    new Dismissal({
      reason: "wont-fix",
      note: null,
      by: Actor.cases.Client.make({}),
      at: AT,
      imported: null,
    })
  );

  expect(Schema.decodeUnknownSync(Dismissal)(dismissed).imported).toBeNull();
});

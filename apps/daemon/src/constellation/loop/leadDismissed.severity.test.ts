/** V-398: a cut Lead-dismissal list never drops a higher Severity for a lower one (ENG-1623). */
import { expect, test } from "bun:test";
import {
  ConstellationId,
  LEAD_DISMISSED_MAX,
  LeadActor,
  type LeadDismissedEntry,
  leadDismissalsOf,
  leadDismissedReading,
  LoopReading,
  SessionId,
  type Severity,
} from "@polaris/protocol";
import { VulnerabilityCaller, VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { draft, OPUS, Scenario, v } from "../../vulnerabilities/decider.testing.ts";
import { DISMISSALS_SHOWN, leadDismissalLines, leadDismissedLines } from "./format.ts";

const OURS = ConstellationId.make("c-ours");

/** One record per Severity, dismissed by our Lead in that order: the last is the newest. */
const dismissedInOrder = (severities: ReadonlyArray<Severity>) => {
  const s = new Scenario();

  s.start(OPUS);
  severities.forEach((severity, i) =>
    s.record(OPUS, draft(`Flaw ${i + 1}`, severity, `src/f${i}.ts`))
  );
  s.finish(OPUS);

  const seat = VulnerabilityCaller.Lead({
    seats: [
      {
        lead: new LeadActor({
          constellationId: OURS,
          sessionId: SessionId.make("lead"),
          harness: "claude",
          model: null,
        }),
        sweeps: new Set(s.book.sweeps.keys()),
      },
    ],
  });

  severities.forEach((_, i) => {
    const refused = s.send(
      seat,
      VulnerabilityCommand.Dismiss({ vulnerabilityId: v(i + 1), reason: "mitigated", note: "n" })
    );

    if (refused !== null) throw new Error(refused);
  });

  return leadDismissalsOf([...s.book.vulnerabilities.values()], OURS);
};

const lows = (n: number): ReadonlyArray<Severity> => Array.from({ length: n }, () => "low");

const rowsOf = (lines: ReadonlyArray<string>) => lines.filter((line) => /^ *V-\d+ \(/.test(line));

test("V-398: a Critical dismissed before 20 Lows is listed, and the cut says 1 Low left out", () => {
  const lines = leadDismissalLines(dismissedInOrder(["critical", ...lows(DISMISSALS_SHOWN)]));

  expect(lines[0]).toBe(`Dismissed by the lead, not the user (${DISMISSALS_SHOWN + 1}):`);
  expect(rowsOf(lines)[0]).toStartWith("  V-1 (Critical, Mitigated)");
  expect(lines.at(-1)).toStartWith("  … and 1 more left out (1 Low): ");
});

test("V-398: a list handed in newest first still prints the higher Severity", () => {
  const entry = (n: number, severity: Severity): LeadDismissedEntry => ({
    id: v(n),
    severity,
    reason: "mitigated",
    note: "n",
    reopened: false,
  });

  const newestFirst = [
    ...Array.from({ length: DISMISSALS_SHOWN }, (_, i) => entry(DISMISSALS_SHOWN + 1 - i, "low")),
    entry(1, "critical"),
  ];

  const lines = leadDismissalLines(newestFirst);

  expect(rowsOf(lines)[0]).toStartWith("  V-1 (Critical");
  expect(lines.at(-1)).toContain("(1 Low)");
});

test("V-398: 25 High dismissals show 20 and say 5 High left out", () => {
  const lines = leadDismissalLines(dismissedInOrder(Array.from({ length: 25 }, () => "high")));

  expect(rowsOf(lines)).toHaveLength(DISMISSALS_SHOWN);
  expect(lines.at(-1)).toStartWith("  … and 5 more left out (5 High): ");
});

test("V-398: a Loop reading cut at its cap keeps the Critical and counts the rest by Severity", () => {
  const all = dismissedInOrder(["critical", "medium", ...lows(LEAD_DISMISSED_MAX + 10)]);

  const reading = LoopReading.cases.Count.make({
    count: 0,
    breakdown: [],
    summary: null,
    ...leadDismissedReading(all),
  });

  expect(reading.leadDismissed).toHaveLength(LEAD_DISMISSED_MAX);
  expect(reading.leadDismissedTotal).toBe(all.length);
  expect(reading.leadDismissed.map((e) => e.severity).slice(0, 2)).toEqual(["critical", "medium"]);
  expect(reading.leadDismissedBySeverity).toEqual([
    { severity: "critical", count: 1 },
    { severity: "medium", count: 1 },
    { severity: "low", count: LEAD_DISMISSED_MAX + 10 },
  ]);

  const lines = leadDismissedLines(reading);

  expect(
    rowsOf(lines)
      .slice(0, 2)
      .map((line) => line.trim().slice(0, 14))
  ).toEqual(["V-1 (Critical,", "V-2 (Medium, M"]);
  expect(lines[0]).toContain(`(${all.length}):`);
  expect(lines.at(-1)).toContain('vulnerabilities { status: "dismissed", checkout: "all" }');
  expect(lines.at(-1)).toContain(
    `and ${LEAD_DISMISSED_MAX + 12 - DISMISSALS_SHOWN} more left out (${LEAD_DISMISSED_MAX + 12 - DISMISSALS_SHOWN} Low)`
  );
});

test("V-398: a reading from before the fix counts what it holds and says the rest has no Severity", () => {
  const all = dismissedInOrder(lows(LEAD_DISMISSED_MAX + 5));
  const { leadDismissedBySeverity: _, ...older } = leadDismissedReading(all);

  const reading = LoopReading.cases.Count.make({
    count: 0,
    breakdown: [],
    summary: null,
    ...older,
  });

  expect(leadDismissedLines(reading).at(-1)).toContain(
    `(${LEAD_DISMISSED_MAX - DISMISSALS_SHOWN} Low, 5 not counted by Severity)`
  );
});

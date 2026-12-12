/** A Loop's reading and reports list every Lead dismissal with its reason (ADR 0146, ENG-1623). */
import { expect, test } from "bun:test";
import {
  ConstellationEvent,
  ConstellationId,
  Constellation,
  CountSource,
  ExitCondition,
  LEAD_DISMISSED_MAX,
  LeadActor,
  type LeadDismissedEntry,
  leadDismissalsOf,
  leadDismissedReading,
  Loop,
  LoopReading,
  LoopRound,
  SessionId,
  TaskId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { planned } from "../../engine/constellation.testing.ts";
import { listed } from "../../store/vulnerabilities.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { CODEX, draft, OPUS, Scenario, USER, v } from "../../vulnerabilities/decider.testing.ts";
import { LoopChecks, readCount } from "./check.ts";
import { graphData } from "../data.ts";
import {
  DISMISSALS_SHOWN,
  leadDismissalLines,
  leadDismissedLines,
  loopEventLine,
  loopStatusLines,
  NOTE_SHOWN,
} from "./format.ts";

const OURS = ConstellationId.make("c-ours");

const L = TaskId.make("L");

const seatOf = (s: Scenario, constellationId: ConstellationId) =>
  VulnerabilityCaller.Lead({
    seats: [
      {
        lead: new LeadActor({
          constellationId,
          sessionId: SessionId.make("lead"),
          harness: "claude",
          model: null,
        }),
        sweeps: new Set(s.book.sweeps.keys()),
      },
    ],
  });

const dismiss = (number: number, note: string) =>
  VulnerabilityCommand.Dismiss({ vulnerabilityId: v(number), reason: "mitigated", note });

/** V-1 and V-2 found by OPUS; the Lead dismissed both, then the user reopened V-2. */
const book = () => {
  const s = new Scenario();

  s.start(OPUS);
  s.record(OPUS, draft("SQL injection in the search route"));
  s.record(OPUS, draft("Path traversal in the export route", "medium", "src/api/export.ts"));
  s.finish(OPUS);
  s.send(seatOf(s, OURS), dismiss(1, "The gateway rate-limits it."));
  s.send(seatOf(s, OURS), dismiss(2, "Only the fixture serves it."));

  return s;
};

test("a reopened Lead dismissal is still listed, with its reason and note, after the standing ones", () => {
  const s = book();

  // V-398: High V-1 before the newer Medium V-2.
  expect(
    leadDismissalsOf([...s.book.vulnerabilities.values()], OURS).map((e) => [e.id, e.reopened])
  ).toEqual([
    [v(1), false],
    [v(2), false],
  ]);

  s.send(USER, VulnerabilityCommand.Reopen({ vulnerabilityId: v(2) }));

  expect(
    leadDismissalsOf([...s.book.vulnerabilities.values()], OURS).map((e) => [
      e.id,
      e.reason,
      e.note,
      e.reopened,
    ])
  ).toEqual([
    [v(1), "mitigated", "The gateway rate-limits it.", false],
    [v(2), "mitigated", "Only the fixture serves it.", true],
  ]);
});

test("V-356: merged-away Lead dismissals stay listed under their dismissed record ids", () => {
  const s = book();

  // User merges two Lead-dismissed records: both V-1 and V-2 stay listed.
  expect(s.send(USER, VulnerabilityCommand.Merge({ from: v(1), into: v(2) }))).toBeNull();
  expect(
    leadDismissalsOf([...s.book.vulnerabilities.values()], OURS).map((e) => [
      e.id,
      e.note,
      e.reopened,
    ])
  ).toEqual([
    [v(2), "Only the fixture serves it.", false],
    [v(1), "The gateway rate-limits it.", false],
  ]);

  // Reopening the survivor marks both the survivor's and the merged-away record's dismissal reopened.
  expect(s.send(USER, VulnerabilityCommand.Reopen({ vulnerabilityId: v(2) }))).toBeNull();
  expect(
    leadDismissalsOf([...s.book.vulnerabilities.values()], OURS).map((e) => [
      e.id,
      e.note,
      e.reopened,
    ])
  ).toEqual([
    [v(2), "Only the fixture serves it.", true],
    [v(1), "The gateway rate-limits it.", true],
  ]);

  // Merging into a fresh Open record keeps both earlier dismissed ids listed without duplicating on V-3.
  s.start(OPUS);
  s.record(OPUS, draft("Stored XSS in the profile page", "high", "src/ui/profile.ts"));
  s.finish(OPUS);
  expect(s.send(OPUS, VulnerabilityCommand.Merge({ from: v(2), into: v(3) }))).toBeNull();
  expect(listed(s.book).map((entry) => entry.id)).toEqual([v(3)]);
  expect(
    leadDismissalsOf([...s.book.vulnerabilities.values()], OURS).map((e) => [
      e.id,
      e.note,
      e.reopened,
    ])
  ).toEqual([
    [v(2), "Only the fixture serves it.", true],
    [v(1), "The gateway rate-limits it.", true],
  ]);
});

test("V-356: user merging an Open record into a survivor holding a merged-away Lead dismissal reopens both", () => {
  const s = book();

  s.start(OPUS);
  s.record(OPUS, draft("Stored XSS in the profile page", "high", "src/ui/profile.ts"));
  s.finish(OPUS);
  expect(s.send(USER, VulnerabilityCommand.Merge({ from: v(1), into: v(2) }))).toBeNull();
  expect(s.send(USER, VulnerabilityCommand.Merge({ from: v(3), into: v(2) }))).toBeNull();

  expect(s.at(2).status).toBe("open");
  expect(
    leadDismissalsOf([...s.book.vulnerabilities.values()], OURS).map((e) => [e.id, e.reopened])
  ).toEqual([
    [v(2), true],
    [v(1), true],
  ]);
});

test("another Constellation's Lead dismissals, and the user's own, are not this Loop's", () => {
  const s = new Scenario();

  s.start(CODEX);
  s.record(CODEX, draft("SQL injection in the search route"));
  s.record(CODEX, draft("Path traversal in the export route", "medium", "src/api/export.ts"));
  s.finish(CODEX);
  s.send(seatOf(s, ConstellationId.make("c-theirs")), dismiss(1, "Theirs."));
  s.send(USER, dismiss(2, "The user's."));

  expect(leadDismissalsOf([...s.book.vulnerabilities.values()], OURS)).toEqual([]);
});

test("a reading over the cap keeps the first entries and the total, and says how many it left out", () => {
  const many = Array.from({ length: LEAD_DISMISSED_MAX + 2 }, (_, i) => ({
    id: v(i + 1),
    severity: "high" as const,
    reason: "mitigated",
    note: "x".repeat(600),
    reopened: false,
  }));

  const capped = LoopReading.cases.Count.make({
    count: 0,
    breakdown: [],
    summary: null,
    ...leadDismissedReading(many),
  });

  expect(capped.leadDismissed).toHaveLength(LEAD_DISMISSED_MAX);
  const lines = leadDismissedLines(capped);

  expect(lines[0]).toContain(`(${LEAD_DISMISSED_MAX + 2}):`);
  expect(lines.at(-1)).toContain(`and ${LEAD_DISMISSED_MAX + 2 - DISMISSALS_SHOWN} more left out`);
  expect(lines.at(-1)).toContain('vulnerabilities { status: "dismissed", checkout: "all" }');
});

test("a list of long notes stays far under the text cap: one line each, notes cut and said so", () => {
  const long = Array.from({ length: 40 }, (_, i) => ({
    id: v(i + 1),
    severity: "high" as const,
    reason: "mitigated",
    note: "n".repeat(8000),
    reopened: false,
  }));

  const lines = leadDismissalLines(long);

  expect(lines).toHaveLength(1 + DISMISSALS_SHOWN + 1);
  expect(lines.join("\n").length).toBeLessThan(16_000 / 2);
  expect(lines[1]).toContain(
    `cut at ${NOTE_SHOWN} characters; vulnerabilities { id: "V-1", checkout: "all" } has it whole`
  );
});

test("V-377: escaped control characters in 20 dismissal notes still stay well under TEXT_CAP", () => {
  const escaped = Array.from({ length: DISMISSALS_SHOWN + 5 }, (_, i) => ({
    id: v(i + 1),
    severity: "critical" as const,
    reason: "false-positive",
    note: "\u2028".repeat(NOTE_SHOWN),
    reopened: false,
  }));

  const text = leadDismissalLines(escaped).join("\n");

  expect(text.length).toBeLessThan(10_000);
  expect(text).toContain(`cut at ${NOTE_SHOWN} characters`);
  expect(text).toContain("and 5 more left out");
});

const entries: ReadonlyArray<LeadDismissedEntry> = [
  {
    id: v(4),
    severity: "high",
    reason: "mitigated",
    note: "Rate-limited\nupstream.",
    reopened: false,
  },
  { id: v(7), severity: "critical", reason: "false-positive", note: "Bound.", reopened: true },
];

const atMedium = CountSource.cases.OpenVulnerabilities.make({ severity: "medium" });

const reading = LoopReading.cases.Count.make({
  count: 1,
  breakdown: [{ severity: "critical", count: 1 }],
  summary: null,
  leadDismissed: [...entries],
});

const graph = () => {
  const base = planned([]).graph;

  return new Constellation({
    ...graphData(base),
    loops: [
      new Loop({
        taskId: L,
        until: ExitCondition.cases.Count.make({ of: atMedium, atMost: 0 }),
        cap: 3,
        round: 1,
        status: "exited",
        rounds: [
          new LoopRound({
            round: 1,
            startedAt: base.createdAt,
            reading,
            met: true,
            checkedAt: base.createdAt,
            after: null,
          }),
        ],
        endedBy: null,
        endedReason: null,
        handedUpAt: null,
        handedUpReason: null,
      }),
    ],
  });
};

test("the count the host reads reaches the Loop's reading with its Lead dismissals", async () => {
  const read = await Effect.runPromise(
    readCount(graph(), atMedium, L).pipe(
      Effect.provideService(LoopChecks, {
        checkout: () => Effect.fail("unused"),
        head: () => Effect.succeed(null),
        count: () =>
          Effect.succeed({
            head: null,
            count: 1,
            breakdown: [{ severity: "critical", count: 1 }],
            remaining: [],
            remainingTotal: 0,
            leadDismissed: entries,
          }),
        timeoutMs: 1000,
      })
    )
  );

  expect(read.reading).toMatchObject({ leadDismissed: entries });
});

test("the Loop's status and the Constellation's completion say who dismissed what, and why", () => {
  const [loop] = graph().loops ?? [];

  if (loop === undefined) throw new Error("expected the Loop");
  const status = loopStatusLines(loop).join("\n");

  expect(status).toContain("Dismissed by the lead, not the user (2):");
  expect(status).toContain("\n      V-4 (High, Mitigated): ");
  expect(status).toContain("\n      V-7 (Critical, False positive, reopened by the user since): ");
  // A Lead's note is its own text: framed, so it can't open a line of its own.
  expect(status).not.toContain("Rate-limited\nupstream.");
  expect(leadDismissalLines([{ ...entries[1]!, now: "fixed" }])).toEqual([
    "Dismissed by the lead, not the user (1):",
    expect.stringMatching(/^  V-7 \(Critical, False positive, reopened by the user, now Fixed\): /),
  ]);
  expect(leadDismissalLines([])).toEqual([]);
});

test("a Loop's exit in what changed lists its Lead dismissals", () => {
  const [loop] = graph().loops ?? [];

  const exited = loopEventLine(
    ConstellationEvent.cases.LoopExited.make({
      constellationId: graph().id,
      revision: 2,
      taskId: L,
      round: 1,
      at: graph().createdAt,
    }),
    loop
  );

  const lines = exited.split("\n");

  expect(lines.slice(0, 2)).toEqual([
    "L: exited after round 1.",
    "  Dismissed by the lead, not the user (2):",
  ]);
  // V-398: the reopened Critical before the standing High.
  expect(lines.slice(2).map((line) => line.slice(0, 8))).toEqual(["    V-7 ", "    V-4 "]);
});

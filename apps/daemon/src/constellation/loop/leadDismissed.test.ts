/** A Loop's reading and reports list every Lead dismissal with its reason (ADR 0146, ENG-1623). */
import { expect, test } from "bun:test";
import {
  ConstellationId,
  Constellation,
  CountSource,
  ExitCondition,
  LeadActor,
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
import { type LeadDismissedEntry, leadDismissals, LoopChecks, readCount } from "./check.ts";
import { graphData } from "../data.ts";
import { leadDismissalLines, loopStatusLines } from "./format.ts";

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

test("a reading lists the Lead's dismissals standing now, and carries one the user reopened", () => {
  const s = book();
  const first = leadDismissals(listed(s.book), OURS, []);

  expect(first.map((e) => [e.id, e.reason, e.note, e.reopened])).toEqual([
    [v(1), "Mitigated", "The gateway rate-limits it.", false],
    [v(2), "Mitigated", "Only the fixture serves it.", false],
  ]);

  s.send(USER, VulnerabilityCommand.Reopen({ vulnerabilityId: v(2) }));

  expect(leadDismissals(listed(s.book), OURS, first).map((e) => [e.id, e.reopened])).toEqual([
    [v(1), false],
    [v(2), true],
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

  expect(leadDismissals(listed(s.book), OURS, [])).toEqual([]);
});

const entries: ReadonlyArray<LeadDismissedEntry> = [
  {
    id: v(4),
    severity: "high",
    reason: "Mitigated",
    note: "Rate-limited\nupstream.",
    reopened: false,
  },
  { id: v(7), severity: "critical", reason: "False positive", note: "Bound.", reopened: true },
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

  expect(status).toContain("Dismissed by the lead, not the user:");
  expect(status).toContain("V-4 (High, Mitigated): ");
  expect(status).toContain("V-7 (Critical, False positive, reopened by the user, counted again)");
  // A Lead's note is its own text: framed, so it can't open a line of its own.
  expect(status).not.toContain("Rate-limited\nupstream.");
  expect(leadDismissalLines(graph())).toEqual([expect.stringMatching(/^L: Dismissed by the lead/)]);
});

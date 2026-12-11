/** A Lead's own dismissal in the decider (ADR 0146, ENG-1623): its scope, stamp and limits. */
import { describe, expect, test } from "bun:test";
import {
  ConstellationId,
  dismissedBy,
  LeadActor,
  RiskFindingId,
  RiskSummaryId,
  SessionId,
  Sweep,
  VULNERABILITY_LIMITS,
  WorktreeId,
} from "@polaris/protocol";
import { Schema } from "effect";
import { emptyBook } from "../store/vulnerabilities.ts";
import { answerOf } from "./leadDismissal.ts";
import { measureList } from "./listSize.ts";
import { type LeadSeat, VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { CODEX, draft, NO_COVERAGE, OPUS, Scenario, USER, v } from "./decider.testing.ts";

const OURS = ConstellationId.make("c-ours");

const THEIRS = ConstellationId.make("c-theirs");

const LEAD_SESSION = SessionId.make("lead-session");

const actor = (constellationId: ConstellationId) =>
  new LeadActor({
    constellationId,
    sessionId: LEAD_SESSION,
    harness: "claude",
    model: "claude-fable-5-2",
  });

/** The Lead of `constellationId`, its Constellation crediting the Sweeps `workers` ran. */
const seat = (s: Scenario, constellationId: ConstellationId, workers: ReadonlyArray<SessionId>) =>
  ({
    lead: actor(constellationId),
    sweeps: new Set(
      [...s.book.sweeps.values()].flatMap((w) =>
        w.sessionId !== null && workers.includes(w.sessionId) ? [w.id] : []
      )
    ),
  }) satisfies LeadSeat;

const asLead = (...seats: ReadonlyArray<LeadSeat>) => VulnerabilityCaller.Lead({ seats });

const leadDismissing = (number: number, note: string | null = "The term is bound by the driver.") =>
  VulnerabilityCommand.Dismiss({ vulnerabilityId: v(number), reason: "false-positive", note });

/** V-1 found by OPUS's Sweep (our worker), V-2 by CODEX's (another Constellation's). */
const world = () => {
  const s = new Scenario();

  s.start(OPUS);
  s.record(OPUS, draft("SQL injection in the search route"));
  s.finish(OPUS);
  s.start(CODEX);
  s.record(CODEX, draft("Path traversal in the export route", "medium", "src/api/export.ts"));
  s.finish(CODEX);

  return s;
};

const ours = (s: Scenario) => asLead(seat(s, OURS, [OPUS.sessionId]));

describe("a Lead dismisses only its own Constellation's Open records", () => {
  test("its dismissal is stamped as the Lead's, with the proposal that stood then", () => {
    const s = world();

    s.send(
      OPUS,
      VulnerabilityCommand.Update({
        vulnerabilityId: v(1),
        evidence: null,
        suggestedFix: null,
        fix: null,
        proposeDismissal: { reason: "false-positive", note: "Bound by the driver." },
        links: [],
      })
    );

    expect(s.send(ours(s), leadDismissing(1, "  Checked: the driver binds it.  "))).toBeNull();
    const dismissal = s.at(1).dismissal!;

    expect(s.at(1).status).toBe("dismissed");
    expect(dismissal.note).toBe("Checked: the driver binds it.");
    expect(dismissal.lead).toEqual({ lead: actor(OURS), proposedBy: OPUS.sessionId });
    expect(dismissedBy(dismissal)._tag).toBe("Lead");
  });

  test("a record no Sweep of its Constellation found is the user's", () => {
    const s = world();

    expect(s.send(ours(s), leadDismissing(2))).toBe("E-LEAD-SCOPE");
    expect(s.at(2).status).toBe("open");
  });

  test("of two seats, the one whose Constellation found it is stamped", () => {
    const s = world();
    const both = asLead(seat(s, THEIRS, [CODEX.sessionId]), seat(s, OURS, [OPUS.sessionId]));

    expect(s.send(both, leadDismissing(1))).toBeNull();
    expect(s.at(1).dismissal?.lead?.lead.constellationId).toBe(OURS);
  });

  test("credit merged in from its own Sweep makes another Constellation's record its own", () => {
    const s = world();

    s.send(USER, VulnerabilityCommand.Merge({ from: v(1), into: v(2) }));

    expect(s.send(ours(s), leadDismissing(2))).toBeNull();
  });

  test("a Fixed one is refused", () => {
    const s = world();

    s.fix(OPUS, 1);
    s.sweep(CODEX, [1]);

    expect(s.at(1).status).toBe("fixed");
    expect(s.send(ours(s), leadDismissing(1))).toBe("E-NOT-OPEN");
  });

  test("a blank note is refused", () => {
    const s = world();

    expect(s.send(ours(s), leadDismissing(1, "   "))).toBe("E-NOTE-REQUIRED");
    expect(s.at(1).status).toBe("open");
  });
});

describe("a merged-away id is the record it was merged into", () => {
  test("the Lead's dismissal lands on the survivor", () => {
    const s = world();

    s.send(USER, VulnerabilityCommand.Merge({ from: v(1), into: v(2) }));

    expect(s.send(ours(s), leadDismissing(1))).toBeNull();
    expect(s.at(2).status).toBe("dismissed");
    expect(s.at(2).dismissal?.lead?.lead.constellationId).toBe(OURS);
  });

  test("the survivor's reopen binds it, though the merged-away id was never reopened", () => {
    const s = world();

    s.send(USER, leadDismissing(2, "The user's."));
    s.send(USER, VulnerabilityCommand.Reopen({ vulnerabilityId: v(2) }));
    s.send(USER, VulnerabilityCommand.Merge({ from: v(1), into: v(2) }));

    expect(s.send(ours(s), leadDismissing(1))).toBe("E-USER-REOPENED");
  });

  test("the survivor's scope decides, not the merged-away record's", () => {
    const s = world();
    const theirs = asLead(seat(s, THEIRS, [CODEX.sessionId]));

    s.send(USER, VulnerabilityCommand.Merge({ from: v(2), into: v(1) }));

    // V-1 carries CODEX's credit now: their Lead may dismiss it through either id.
    expect(s.send(theirs, leadDismissing(2))).toBeNull();
    expect(s.at(1).dismissal?.lead?.lead.constellationId).toBe(THEIRS);
  });
});

const escaped = "\u0001".repeat(VULNERABILITY_LIMITS.text);

const sweepCodec = Schema.decodeSync(Sweep);

/** V-1 at home in the Workspace; CODEX's heavy records fill a Worktree's book to the budget. */
const crowded = () => {
  const s = world();
  let n = 0;

  s.start(CODEX);

  while (
    s.record(CODEX, {
      ...draft(`Flaw ${n}`, "high", `src/flaw-${n}.ts`),
      description: escaped,
      attackScenario: escaped,
      suggestedFix: escaped,
    }) === null
  )
    n += 1;
  s.finish(CODEX);

  const worktree = WorktreeId.make("wt-heavy");

  s.book = {
    ...s.book,
    sweeps: new Map(
      [...s.book.sweeps].map(([id, sweep]) => [
        id,
        sweep.sessionId === CODEX.sessionId
          ? sweepCodec({ ...Schema.encodeSync(Sweep)(sweep), worktreeId: worktree })
          : sweep,
      ])
    ),
  };

  return s;
};

describe("a Lead's dismissal is budgeted against the record's home book", () => {
  test("a Workspace past the budget in total does not refuse it", () => {
    const s = crowded();
    const note = "n".repeat(512 * 1024);

    expect(measureList(s.book).within).toBe(true);
    expect(s.send(ours(s), leadDismissing(1, note))).toBeNull();
    // Measured over the Workspace, the same dismissal would pass the budget.
    expect(measureList(s.book).within).toBe(false);
  });

  test("a home book it would push past the budget refuses it", () => {
    const s = world();

    expect(s.send(ours(s), leadDismissing(1, "n".repeat(9 * 1024 * 1024)))).toBe("E-TOO-LARGE");
    expect(s.at(1).status).toBe("open");
  });
});

describe("the user's reopen is final", () => {
  test("no Lead dismisses again what the user reopened, even after the user dismissed it once more", () => {
    const s = world();
    const reopen = VulnerabilityCommand.Reopen({ vulnerabilityId: v(1) });

    s.send(ours(s), leadDismissing(1));
    expect(s.send(USER, reopen)).toBeNull();
    expect(s.at(1).reopenedByUser).toBe(true);
    expect(s.send(ours(s), leadDismissing(1))).toBe("E-USER-REOPENED");

    s.send(
      USER,
      VulnerabilityCommand.Dismiss({ vulnerabilityId: v(1), reason: "wont-fix", note: null })
    );
    s.send(USER, reopen);
    expect(s.send(ours(s), leadDismissing(1))).toBe("E-USER-REOPENED");
    // The user still decides it.
    expect(s.send(USER, leadDismissing(1))).toBeNull();
  });

  test.each([
    ["merged into another Open one", 1, 2],
    ["another Open one merged into it", 2, 1],
  ] as const)("the mark survives the reopened record being %s", (_name, from, into) => {
    const s = world();

    const userDismiss = VulnerabilityCommand.Dismiss({
      vulnerabilityId: v(1),
      reason: "wont-fix",
      note: null,
    });

    s.send(USER, userDismiss);
    s.send(USER, VulnerabilityCommand.Reopen({ vulnerabilityId: v(1) }));
    expect(s.send(OPUS, VulnerabilityCommand.Merge({ from: v(from), into: v(into) }))).toBeNull();

    expect(s.at(into).reopenedByUser).toBe(true);
    expect(s.send(ours(s), leadDismissing(into))).toBe("E-USER-REOPENED");
  });

  test("the user's merge of a Dismissed one into an Open one counts as the user's reopen", () => {
    const s = world();

    s.send(ours(s), leadDismissing(1));
    s.send(USER, VulnerabilityCommand.Merge({ from: v(1), into: v(2) }));

    expect(s.at(2).status).toBe("open");
    expect(s.send(ours(s), leadDismissing(2))).toBe("E-USER-REOPENED");
  });
});

describe("a Lead's authority is dismissing, and no one else's caller has it", () => {
  test("an agent's Dismiss that the commit did not bind to a seat stays the user's", () => {
    const s = world();

    expect(s.send(OPUS, leadDismissing(1))).toBe("E-USER-ONLY");
  });

  test.each([
    ["reopen", VulnerabilityCommand.Reopen({ vulnerabilityId: v(1) })],
    ["merge", VulnerabilityCommand.Merge({ from: v(1), into: v(2) })],
    ["start a Sweep", VulnerabilityCommand.StartSweep({ scope: "the API" })],
    [
      "record",
      VulnerabilityCommand.Record({ draft: draft("Another flaw"), fingerprints: [], known: null }),
    ],
    [
      "update",
      VulnerabilityCommand.Update({
        vulnerabilityId: v(1),
        evidence: null,
        suggestedFix: "Bind it.",
        fix: null,
        proposeDismissal: null,
        links: [],
      }),
    ],
    [
      "finish a Sweep",
      VulnerabilityCommand.FinishSweep({ coverage: NO_COVERAGE, noLongerFinds: [] }),
    ],
    [
      "link a Risk Finding",
      VulnerabilityCommand.LinkFinding({
        vulnerabilityId: v(1),
        summaryId: RiskSummaryId.make("rs-1"),
        findingId: RiskFindingId.make("f-1"),
      }),
    ],
  ])("a Lead caller may not %s", (_name, command) => {
    const s = world();

    expect(s.send(ours(s), command)).toBe("E-LEAD-ONLY");
  });
});

describe("what a committed command answers stays within the caller's checkout", () => {
  const leadAgent = VulnerabilityCaller.Agent({
    sessionId: LEAD_SESSION,
    harness: "claude",
    model: "claude-fable-5-2",
  });

  test("the Lead's own dismissal adds that record alone", () => {
    const s = world();

    s.send(ours(s), leadDismissing(1));

    expect([
      ...answerOf(leadAgent, leadDismissing(1), s.book, emptyBook).vulnerabilities.keys(),
    ]).toEqual([v(1)]);
  });

  test.each([
    ["another session's Dismiss of the Lead's record", OPUS, leadDismissing(1)],
    ["the Lead's Dismiss of a record it did not dismiss", leadAgent, leadDismissing(2)],
    ["any other command", leadAgent, VulnerabilityCommand.Reopen({ vulnerabilityId: v(1) })],
  ])("%s answers the checkout's book only", (_, caller, command) => {
    const s = world();

    s.send(ours(s), leadDismissing(1));

    expect(answerOf(caller, command, s.book, emptyBook)).toBe(emptyBook);
  });
});

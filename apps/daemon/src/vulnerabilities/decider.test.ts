import { describe, expect, test } from "bun:test";
import {
  Actor,
  DomainEvent,
  EvidenceAttachment,
  RiskFindingId,
  RiskSummaryId,
  SessionId,
  SweepId,
  VulnerabilityEvidence,
  VulnerabilityLink,
} from "@polaris/protocol";
import { listed } from "../store/vulnerabilities.ts";
import { VulnerabilityCommand } from "./commands.ts";
import {
  CODEX,
  DAEMON,
  draft,
  OPUS,
  OPUS_AGAIN,
  Scenario,
  SONNET,
  USER,
  v,
} from "./decider.testing.ts";

const INJECTION = draft("SQL injection in the search route");

const TRAVERSAL = draft("Path traversal in the export route", "medium", "src/api/export.ts");

/** A Workspace with V-1 recorded by an Opus session's Sweep, which then finished. */
const recorded = () => {
  const s = new Scenario();

  s.start(OPUS);
  s.record(OPUS, INJECTION);
  s.finish(OPUS);

  return s;
};

const dismissing = (number: number) =>
  VulnerabilityCommand.Dismiss({
    vulnerabilityId: v(number),
    reason: "false-positive",
    note: "The term is bound, not concatenated.",
  });

const proposing = (number: number) =>
  VulnerabilityCommand.Update({
    vulnerabilityId: v(number),
    evidence: null,
    suggestedFix: null,
    fix: null,
    proposeDismissal: { reason: "used-in-tests", note: "Only the fixture server serves it." },
    links: [],
  });

describe("Fixed needs a later Sweep on another Harness or Model than the fix", () => {
  test("a Sweep on the fix's own Harness and Model leaves it Open", () => {
    const s = recorded();

    s.fix(OPUS, 1);

    expect(s.sweep(OPUS_AGAIN, [1])).toBeNull();
    expect(s.at(1).status).toBe("open");
    expect(s.book.sweeps.get(s.at(1).credits[0]!.sweepId)?.fixed).toEqual([]);
  });

  test.each([
    ["another Model of the same Harness", SONNET],
    ["another Harness", CODEX],
  ])("a later Sweep on %s makes it Fixed", (_name, sweeper) => {
    const s = recorded();

    s.fix(OPUS, 1);
    s.sweep(sweeper, [1]);

    const fixed = s.at(1);
    const by = [...s.book.sweeps.values()].at(-1);

    expect(fixed.status).toBe("fixed");
    expect(fixed.fixedBy).toBe(by?.id ?? null);
    expect(by?.fixed).toEqual([v(1)]);
    expect(by?.noLongerFound).toEqual([v(1)]);
  });

  test("recording a fix alone never makes it Fixed", () => {
    const s = recorded();

    s.fix(OPUS, 1);

    expect(s.at(1).status).toBe("open");
    expect(s.at(1).fixes.map((fix) => [fix.harness, fix.model, fix.commit])).toEqual([
      ["claude", "claude-opus-5-5", "0a1b2c3d"],
    ]);
  });

  test("a Sweep that no longer finds it stays Open while no fix is recorded", () => {
    const s = recorded();

    s.sweep(CODEX, [1]);

    expect(s.at(1).status).toBe("open");
  });

  test("a Sweep that started before the fix was recorded can't confirm it", () => {
    const s = recorded();

    s.start(CODEX);
    s.fix(OPUS, 1);
    s.finish(CODEX, [1]);

    expect(s.at(1).status).toBe("open");

    s.sweep(SONNET, [1]);

    expect(s.at(1).status).toBe("fixed");
  });

  test("a Sweep on the Model of one of two fixes can't confirm either", () => {
    const s = recorded();

    s.fix(OPUS, 1);
    s.fix(CODEX, 1);
    s.sweep(CODEX, [1]);

    expect(s.at(1).status).toBe("open");

    s.sweep(SONNET, [1]);

    expect(s.at(1).status).toBe("fixed");
  });

  test("a fix is refused on a Vulnerability that isn't Open", () => {
    const s = recorded();

    s.send(USER, dismissing(1));

    expect(s.fix(OPUS, 1)).toBe("E-NOT-OPEN");
    expect(s.at(1).fixes).toEqual([]);
  });
});

describe("a Fixed Vulnerability reopens only when a later Sweep finds it again", () => {
  const fixed = () => {
    const s = recorded();

    s.fix(OPUS, 1);
    s.sweep(CODEX, [1]);

    return s;
  };

  test("the user can't reopen it", () => {
    const s = fixed();

    expect(s.send(USER, VulnerabilityCommand.Reopen({ vulnerabilityId: v(1) }))).toBe("E-FIXED");
    expect(s.at(1).status).toBe("fixed");
  });

  test("a Sweep recording the same flaw reopens it, and its old fix no longer stands", () => {
    const s = fixed();

    s.start(SONNET);
    s.record(SONNET, INJECTION);
    s.finish(SONNET);

    expect(s.at(1).status).toBe("open");
    expect(s.at(1).fixedBy).toBeNull();
    expect(listed(s.book)).toHaveLength(1);

    // The earlier fix did not hold, so another independent Sweep alone can't close it.
    s.sweep(CODEX, [1]);

    expect(s.at(1).status).toBe("open");

    s.fix(OPUS, 1);
    s.sweep(CODEX, [1]);

    expect(s.at(1).status).toBe("fixed");
  });

  test("a Sweep that started before the fix was confirmed is credited and leaves it Fixed", () => {
    const s = recorded();

    // S-2 starts, then the fix lands and S-3 confirms it; S-2 records what it saw before.
    s.start(SONNET);
    s.fix(OPUS, 1);
    s.sweep(CODEX, [1]);

    expect(s.at(1).fixedBy).toBe(SweepId.make("S-3"));
    expect(s.record(SONNET, INJECTION, 1)).toBeNull();
    expect(s.at(1).status).toBe("fixed");
    expect(s.at(1).fixedBy).toBe(SweepId.make("S-3"));
    expect(s.at(1).credits.map((c) => String(c.sweepId))).toEqual(["S-1", "S-2"]);
    expect(s.log.findLast(DomainEvent.guards.VulnerabilityFound)?.reopens).toBe(false);

    // The same session's next Sweep starts after S-3, so its find reopens it.
    s.finish(SONNET);
    s.start(SONNET);
    s.record(SONNET, INJECTION);

    expect(s.at(1).status).toBe("open");
    expect(s.log.findLast(DomainEvent.guards.VulnerabilityFound)?.reopens).toBe(true);
  });
});

describe("only the user dismisses", () => {
  test("an agent's dismissal is refused and leaves it Open", () => {
    const s = recorded();

    expect(s.send(OPUS, dismissing(1))).toBe("E-USER-ONLY");
    expect(s.at(1).status).toBe("open");
    expect(s.at(1).dismissal).toBeNull();
  });

  test("an agent proposes with a reason, and it stays Open until the user decides", () => {
    const s = recorded();

    expect(s.send(OPUS, proposing(1))).toBeNull();
    expect(s.at(1).status).toBe("open");
    expect(s.at(1).proposedDismissal).toMatchObject({
      reason: "used-in-tests",
      note: "Only the fixture server serves it.",
      sessionId: "opus-session",
    });

    expect(s.send(USER, dismissing(1))).toBeNull();
    expect(s.at(1).status).toBe("dismissed");
    expect(s.at(1).dismissal).toMatchObject({
      reason: "false-positive",
      by: Actor.cases.Client.make({}),
    });
    expect(s.at(1).proposedDismissal).toBeNull();
  });

  test("a Dismissed one reopens for the user, and never for an agent", () => {
    const s = recorded();

    s.send(USER, dismissing(1));

    const reopen = VulnerabilityCommand.Reopen({ vulnerabilityId: v(1) });

    expect(s.send(CODEX, reopen)).toBe("E-USER-ONLY");
    expect(s.at(1).status).toBe("dismissed");

    expect(s.send(USER, reopen)).toBeNull();
    expect(s.at(1).status).toBe("open");
    expect(s.at(1).dismissal).toBeNull();
    expect(s.send(USER, reopen)).toBe("E-ALREADY-OPEN");
  });

  test("a Sweep that finds a Dismissed one again is credited and leaves it Dismissed", () => {
    const s = recorded();

    s.send(USER, dismissing(1));
    s.start(CODEX);

    expect(s.record(CODEX, INJECTION)).toBeNull();
    expect(s.at(1).status).toBe("dismissed");
    expect(s.at(1).credits.map((credit) => String(credit.sweepId))).toEqual(["S-1", "S-2"]);
  });

  test("a Sweep can't make a Dismissed one Fixed", () => {
    const s = recorded();

    s.fix(OPUS, 1);
    s.send(USER, dismissing(1));
    s.sweep(CODEX, [1]);

    expect(s.at(1).status).toBe("dismissed");
  });
});

describe("recording", () => {
  test("the same flaw recorded twice is one Vulnerability, credited to both Sweeps", () => {
    const s = recorded();

    s.start(CODEX);
    s.record(CODEX, {
      ...INJECTION,
      severity: "critical",
      title: "SQL Injection in the `search` route.",
    });

    expect(listed(s.book).map((x) => String(x.id))).toEqual(["V-1"]);
    expect(s.at(1).credits.map((c) => [String(c.sweepId), c.severity])).toEqual([
      ["S-1", "high"],
      ["S-2", "critical"],
    ]);
    // Disagreements are kept; the highest ranks.
    expect(s.at(1).severity).toBe("critical");
    expect(s.book.sweeps.get(s.at(1).credits[1]!.sweepId)?.found).toEqual([v(1)]);
  });

  test("a Sweep recording it again with a lower Severity keeps the higher one", () => {
    const s = new Scenario();

    s.start(OPUS);
    s.record(OPUS, draft("SQL injection in the search route", "critical"));
    s.record(OPUS, draft("SQL injection in the search route", "low"));

    expect(s.at(1).severity).toBe("critical");
    expect(s.at(1).credits.map((c) => c.severity)).toEqual(["critical"]);
  });

  test("a different flaw gets the next id", () => {
    const s = recorded();

    s.start(CODEX);
    s.record(CODEX, TRAVERSAL);

    expect(listed(s.book).map((x) => [String(x.id), x.title])).toEqual([
      ["V-1", INJECTION.title],
      ["V-2", TRAVERSAL.title],
    ]);
  });

  test("a record naming a known Vulnerability credits the Sweep instead of adding one", () => {
    const s = recorded();

    s.start(CODEX);

    expect(s.record(CODEX, draft("Unsanitised term reaches the database", "low"), 1)).toBeNull();
    expect(listed(s.book)).toHaveLength(1);
    expect(s.at(1).title).toBe(INJECTION.title);
    expect(s.record(CODEX, TRAVERSAL, 9)).toBe("E-UNKNOWN");
  });

  test("it needs a running Sweep, and a session runs one at a time", () => {
    const s = new Scenario();

    expect(s.record(OPUS, INJECTION)).toBe("E-NO-SWEEP");
    expect(s.start(OPUS)).toBeNull();
    expect(s.start(OPUS, "the worker")).toBe("E-SWEEP-RUNNING");
    expect(s.start(CODEX, "the worker")).toBeNull();
    expect(s.finish(OPUS)).toBeNull();
    expect(s.record(OPUS, INJECTION)).toBe("E-NO-SWEEP");
    expect(
      [...s.book.sweeps.values()].map((x) => [String(x.id), x.scope, x.endedAt !== null])
    ).toEqual([
      ["S-1", "the API", true],
      ["S-2", "the worker", false],
    ]);
  });

  test("the user's Clients don't run Sweeps", () => {
    const s = new Scenario();

    expect(s.start(USER)).toBe("E-AGENT-ONLY");
    expect(s.book.sweeps.size).toBe(0);
  });

  test("Proved evidence replaces Reasoned, and Reasoned never replaces Proved", () => {
    const s = recorded();

    const repro = EvidenceAttachment.cases.Repro.make({
      command: "curl 'localhost:3000/search?q=%27'",
      output: '500 syntax error at or near "\'"',
    });

    s.start(CODEX);
    s.record(CODEX, {
      ...INJECTION,
      evidence: VulnerabilityEvidence.cases.Proved.make({ attachments: [repro] }),
    });
    s.finish(CODEX);
    s.start(SONNET);
    s.record(SONNET, INJECTION);

    expect(s.at(1).evidence).toEqual(
      VulnerabilityEvidence.cases.Proved.make({
        attachments: [
          EvidenceAttachment.cases.Repro.make({ ...repro, by: SessionId.make("codex-session") }),
        ],
      })
    );
  });

  test("a Sweep can't both find a Vulnerability and no longer find it", () => {
    const s = recorded();

    s.start(CODEX);
    s.record(CODEX, INJECTION);

    expect(s.finish(CODEX, [1])).toBe("E-CONTRADICTION");
    expect(s.finish(CODEX, [7])).toBe("E-UNKNOWN");
    expect(s.finish(CODEX)).toBeNull();
  });
});

describe("duplicates merge", () => {
  /** V-1 (high, Opus) and V-2 (medium, Codex): one flaw recorded under two titles. */
  const twice = () => {
    const s = recorded();

    s.start(CODEX);
    s.record(CODEX, draft("Search term is concatenated into SQL", "medium"));
    s.finish(CODEX);

    return s;
  };

  const merging = (from: number, into: number) =>
    VulnerabilityCommand.Merge({ from: v(from), into: v(into) });

  test("the kept record takes the other's credits, and the other's id names it", () => {
    const s = twice();

    expect(s.send(USER, merging(2, 1))).toBeNull();
    expect(listed(s.book).map((x) => String(x.id))).toEqual(["V-1"]);
    expect(s.at(2).id).toBe(v(1));
    expect(s.at(1).merged).toEqual([v(2)]);
    expect(s.at(1).credits.map((c) => [String(c.sweepId), c.severity])).toEqual([
      ["S-1", "high"],
      ["S-2", "medium"],
    ]);
    expect(s.book.sweeps.get(s.at(1).credits[1]!.sweepId)?.found).toEqual([v(1)]);
  });

  test("a later record of the merged-away flaw lands on the kept one", () => {
    const s = twice();

    s.send(USER, merging(2, 1));
    s.start(SONNET);
    s.record(SONNET, draft("Search term is concatenated into SQL", "critical"));

    expect(listed(s.book)).toHaveLength(1);
    expect(s.at(1).severity).toBe("critical");
  });

  test("the user merging an Open record into a Dismissed one reopens it", () => {
    const s = twice();

    s.send(USER, dismissing(1));

    expect(s.send(USER, merging(2, 1))).toBeNull();
    expect(s.at(1).status).toBe("open");
    expect(s.at(1).dismissal).toBeNull();
  });

  test("the user merging a Dismissed record into an Open one keeps it Open", () => {
    const s = twice();

    s.send(USER, dismissing(2));
    s.send(USER, merging(2, 1));

    expect(s.at(1).status).toBe("open");
  });

  test.each([
    ["the Open record into the Dismissed one", 2, 1],
    ["the Dismissed record into the Open one", 1, 2],
  ])("an agent can't undo a dismissal by merging %s", (_name, from, into) => {
    const s = twice();

    s.send(USER, dismissing(1));

    expect(s.send(SONNET, merging(from, into))).toBe("E-USER-ONLY");
    expect(s.at(1).status).toBe("dismissed");
    expect(s.at(2).status).toBe("open");
    expect(listed(s.book)).toHaveLength(2);
  });

  /** V-1 Fixed (confirmed by S-3), and V-2 Open, last found by S-2 before that. */
  const fixedAndOpen = () => {
    const s = twice();

    s.fix(OPUS, 1);
    s.sweep(CODEX, [1]);

    return s;
  };

  test.each([
    ["an agent", SONNET, 2, 1],
    ["an agent, the other way", SONNET, 1, 2],
    ["the user", USER, 2, 1],
  ])("%s can't reopen a Fixed record by merging an earlier Open one", (_name, by, from, into) => {
    const s = fixedAndOpen();

    expect(s.send(by, merging(from, into))).toBe("E-FIXED");
    expect(s.at(1).status).toBe("fixed");
    expect(s.at(2).status).toBe("open");
  });

  test.each([
    ["into the Fixed record", 2, 1],
    ["into itself, taking the Fixed record", 1, 2],
  ])(
    "an Open record a later Sweep found merges %s, and the result is Open",
    (_name, from, into) => {
      const s = fixedAndOpen();

      // S-4 starts after S-3 confirmed the fix, and finds the flaw under its other title.
      s.start(SONNET);
      s.record(SONNET, draft("Search term is concatenated into SQL", "medium"));
      s.finish(SONNET);

      expect(s.send(SONNET, merging(from, into))).toBeNull();
      expect(s.at(into).status).toBe("open");
      expect(s.at(into).fixedBy).toBeNull();
      expect(listed(s.book)).toHaveLength(1);
    }
  );

  test("a Dismissed record and a Fixed one don't merge, even for the user", () => {
    const s = fixedAndOpen();

    s.send(USER, dismissing(2));

    expect(s.send(USER, merging(2, 1))).toBe("E-NOT-OPEN");
    expect(s.send(USER, merging(1, 2))).toBe("E-NOT-OPEN");
    expect(s.at(1).status).toBe("fixed");
    expect(s.at(2).status).toBe("dismissed");
  });

  test.each([
    ["the later-confirmed record into the earlier one", 2, 1],
    ["the earlier-confirmed record into the later one", 1, 2],
  ])("two Fixed records merged keep the later confirming Sweep: %s", (_name, from, into) => {
    const s = fixedAndOpen();

    // S-4 starts; then V-2 is fixed and S-5 confirms it. S-4 looked before that.
    s.start(SONNET);
    s.fix(OPUS, 2);
    s.sweep(CODEX, [2]);

    expect(s.at(2).fixedBy).toBe(SweepId.make("S-5"));
    expect(s.send(OPUS, merging(from, into))).toBeNull();
    expect(s.at(into).status).toBe("fixed");
    expect(s.at(into).fixedBy).toBe(SweepId.make("S-5"));
    expect(s.record(SONNET, INJECTION, into)).toBeNull();
    expect(s.at(into).status).toBe("fixed");
  });

  test("two Dismissed records merge and stay Dismissed", () => {
    const s = twice();

    s.send(USER, dismissing(1));
    s.send(USER, dismissing(2));

    expect(s.send(SONNET, merging(2, 1))).toBeNull();
    expect(s.at(1).status).toBe("dismissed");
    expect(s.at(1).dismissal?.reason).toBe("false-positive");
  });

  test.each([
    ["the Low record into the Critical one", 2, 1],
    ["the Critical record into the Low one", 1, 2],
  ])("one Sweep's two records keep the higher Severity when %s merges", (_name, from, into) => {
    const s = new Scenario();

    s.start(OPUS);
    s.record(OPUS, draft("SQL injection in the search route", "critical"));
    s.record(OPUS, draft("Search term is concatenated into SQL", "low"));

    expect(s.send(OPUS, merging(from, into))).toBeNull();
    expect(s.at(into).severity).toBe("critical");
    expect(s.at(into).credits.map((c) => [String(c.sweepId), c.severity])).toEqual([
      ["S-1", "critical"],
    ]);
  });

  test("an agent may merge, and a dismissal still reaches the kept record by either id", () => {
    const s = twice();

    expect(s.send(SONNET, merging(2, 1))).toBeNull();
    expect(s.send(USER, dismissing(2))).toBeNull();
    expect(s.at(1).status).toBe("dismissed");
  });

  test("a record merges once, and never into itself", () => {
    const s = twice();

    expect(s.send(USER, merging(1, 1))).toBe("E-SAME");
    expect(s.send(USER, merging(2, 1))).toBeNull();
    expect(s.send(USER, merging(2, 1))).toBe("E-MERGED");
    expect(s.send(USER, merging(1, 2))).toBe("E-SAME");
    expect(s.send(USER, merging(5, 1))).toBe("E-UNKNOWN");
  });
});

describe("a Risk Finding on a fixing change links to its Vulnerability", () => {
  const summaryId = RiskSummaryId.make("summary-1");
  const findingId = RiskFindingId.make("finding-1");
  const linking = VulnerabilityCommand.LinkFinding({ vulnerabilityId: v(1), summaryId, findingId });

  test("the Finding points at it and takes its Severity, and the Vulnerability links back", () => {
    const s = recorded();

    expect(s.send(DAEMON, linking)).toBeNull();
    expect(s.at(1).links).toContainEqual(
      VulnerabilityLink.cases.RiskFinding.make({ summaryId, findingId })
    );
    expect(s.log.findLast(DomainEvent.guards.RiskFindingLinked)).toMatchObject({
      summaryId,
      findingId,
      vulnerabilityId: v(1),
      severity: "high",
    });
  });

  test("an agent can't link: it could lower a Finding on its own change", () => {
    const s = recorded();

    expect(s.send(CODEX, linking)).toBe("E-REVIEWER-ONLY");
    expect(s.at(1).links.some(VulnerabilityLink.guards.RiskFinding)).toBe(false);
    expect(s.log.some(DomainEvent.guards.RiskFindingLinked)).toBe(false);
  });

  test("a Dismissed Vulnerability hands its Severity to no Finding", () => {
    const s = recorded();
    s.send(USER, dismissing(1));

    expect(s.send(DAEMON, linking)).toBe("E-NOT-OPEN");
    expect(s.log.some(DomainEvent.guards.RiskFindingLinked)).toBe(false);
  });
});

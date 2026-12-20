import { describe, expect, test } from "bun:test";
import { SessionId, SweepPairing } from "@polaris/protocol";
import {
  graphsOf,
  ONE,
  reassigned,
  SR,
  SR1,
  SR2,
  sweeping,
  TWO,
  withAccepted,
} from "../constellation/sweeps/testing.ts";
import { samePair } from "./storedGate.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { agent, draft, OPUS, Scenario, USER, v } from "./decider.testing.ts";

const FIRST = agent(ONE, "codex", "gpt-6-sol");

const SECOND = agent(TWO, "claude", "claude-mythos-5-2");

const THIRD = SessionId.make("pair-one-again");

/** Both pairs of SR dispatched and each with a Sweep running: S-1 is SR-1's, S-2 is SR-2's. */
const paired = () => {
  const s = new Scenario();

  s.graphs = graphsOf(sweeping());
  s.start(FIRST);
  s.start(SECOND);

  return s;
};

const update = (number: number) =>
  VulnerabilityCommand.Update({
    vulnerabilityId: v(number),
    evidence: null,
    suggestedFix: "Bind the search term as a parameter.",
    fix: null,
    proposeDismissal: null,
    links: [],
  });

const merge = (from: number, into: number) =>
  VulnerabilityCommand.Merge({ from: v(from), into: v(into) });

const pairingOf = (s: Scenario, sweep: string) => {
  const pairing = [...s.book.sweeps.values()].find((one) => one.id === sweep)?.pairing;

  return pairing == null ? null : `${pairing.taskId} ${pairing.worker}`;
};

describe("a Sweep's pairing comes from the graph the decision is made against", () => {
  test("an old pairing matches the same worker on Sol with Daybreak, not ordinary Sol", () => {
    const current = [...paired().book.sweeps.values()][0]!.pairing!;

    const fields = {
      constellationId: current.constellationId,
      taskId: SR,
      worker: SR1,
      harness: "codex",
      pairs: 2,
      partitioned: false,
    };

    expect(samePair(current, new SweepPairing({ ...fields, model: "daybreak-blue" }))).toBe(true);
    expect(samePair(current, new SweepPairing({ ...fields, model: "gpt-6-sol" }))).toBe(false);
  });

  test("a pair's worker gets its worker Task; any other session gets none", () => {
    const s = paired();

    s.start(OPUS);

    expect(pairingOf(s, "S-1")).toBe(`${SR} ${SR1}`);
    expect(pairingOf(s, "S-2")).toBe(`${SR} ${SR2}`);
    expect(pairingOf(s, "S-3")).toBeNull();
  });
});

describe("a record only a sibling pair found is not there for the other pair", () => {
  test("known, an update, noLongerFinds and a merge that name it are all unknown", () => {
    const s = paired();

    s.record(FIRST, draft("SQL injection in search"));

    expect(s.record(SECOND, draft("Something else", "low", "src/other.ts"), 1)).toBe("E-UNKNOWN");
    expect(s.send(SECOND, update(1))).toBe("E-UNKNOWN");
    expect(s.finish(SECOND, [1])).toBe("E-UNKNOWN");
    // A running pair's merge is refused before any id is read (V-411).
    expect(s.send(SECOND, merge(1, 1))).toBe("E-SWEEP-INDEPENDENT");
    expect(s.at(1).credits.map((c) => String(c.sweepId))).toEqual(["S-1"]);
  });

  test("the same flaw recorded by the other pair still lands on the one record, credited to both", () => {
    const s = paired();

    s.record(FIRST, draft("SQL injection in search", "high"));

    expect(s.record(SECOND, draft("SQL injection in search", "critical"))).toBeNull();
    expect(s.book.vulnerabilities.size).toBe(1);
    expect(s.at(1).credits.map((c) => `${c.sweepId} ${c.severity}`)).toEqual([
      "S-1 high",
      "S-2 critical",
    ]);
  });

  test("blind dedup uses the first report, not a subsequent hidden fingerprint", () => {
    const s = paired();
    const original = draft("Parser configuration");
    const addition = draft("Alternate configuration", "medium", "src/settings.ts");

    s.record(FIRST, original);
    s.record(FIRST, addition, 1);
    expect(s.record(SECOND, addition)).toBeNull();
    expect(s.record(SECOND, original)).toBeNull();
    expect(s.at(2).credits.map((c) => String(c.sweepId))).toEqual(["S-2"]);
    expect(s.at(1).credits.map((c) => String(c.sweepId))).toEqual(["S-1", "S-2"]);
  });

  test("it is there again once every pair's Claim is accepted", () => {
    const s = paired();

    s.record(FIRST, draft("SQL injection in search"));
    s.graphs = graphsOf(withAccepted(sweeping(), [SR1, SR2]));

    expect(s.send(SECOND, update(1))).toBeNull();
  });
});

describe("while a paired review runs, its records are the finding pair's and the user's", () => {
  test("another agent can't add to a record only one pair found; that pair can", () => {
    const s = paired();

    s.record(FIRST, draft("SQL injection in search"));

    expect(s.send(OPUS, update(1))).toBe("E-SWEEP-INDEPENDENT");
    expect(s.at(1).suggestedFix).toBeNull();
    expect(s.send(FIRST, update(1))).toBeNull();
    expect(s.at(1).suggestedFix).toBe("Bind the search term as a parameter.");
  });

  test("no agent merges two pairs' different finds into one both found; the user does", () => {
    const s = paired();

    s.record(FIRST, draft("SQL injection in search", "high", "src/api/search.ts"));
    s.record(SECOND, draft("Open redirect on sign-in", "medium", "src/api/login.ts"));

    expect(s.send(OPUS, merge(2, 1))).toBe("E-SWEEP-INDEPENDENT");
    // The pair gets the one answer every running pair's merge gets, seen record or not (V-411).
    expect(s.send(FIRST, merge(2, 1))).toBe("E-SWEEP-INDEPENDENT");
    expect(s.at(1).credits).toHaveLength(1);
    expect(s.send(USER, merge(2, 1))).toBeNull();
    expect(s.at(1).credits.map((c) => String(c.sweepId))).toEqual(["S-1", "S-2"]);
  });

  test("a pair can't merge two of its own finds either: only the user merges while it runs", () => {
    const s = paired();

    s.record(FIRST, draft("SQL injection in search", "high", "src/api/search.ts"));
    s.record(FIRST, draft("Open redirect on sign-in", "medium", "src/api/login.ts"));

    expect(s.send(FIRST, merge(2, 1))).toBe("E-SWEEP-INDEPENDENT");
  });

  test("an agent merges them once the review has settled", () => {
    const s = paired();

    s.record(FIRST, draft("SQL injection in search", "high", "src/api/search.ts"));
    s.record(SECOND, draft("Open redirect on sign-in", "medium", "src/api/login.ts"));
    s.graphs = graphsOf(withAccepted(sweeping(), [SR1, SR2]));

    expect(s.send(OPUS, merge(2, 1))).toBeNull();
  });
});

describe("a Sweep belongs to the pair its session works when it records", () => {
  test("a session that lost its pair's Task can't record into the Sweep it started for it", () => {
    const s = paired();

    s.graphs = graphsOf(reassigned(sweeping(), SR1, "w3", THIRD));

    expect(s.record(FIRST, draft("SQL injection in search"))).toBe("E-SWEEP-ABANDONED");
    expect(s.finish(FIRST)).toBe("E-SWEEP-ABANDONED");
    expect(s.book.vulnerabilities.size).toBe(0);
  });

  test("the session that took the Task over closes the abandoned Sweep when it starts its own", () => {
    const s = paired();

    s.graphs = graphsOf(reassigned(sweeping(), SR1, "w3", THIRD));

    expect(s.start(agent(THIRD, "codex", "gpt-6-sol"))).toBeNull();

    const [left, , taken] = [...s.book.sweeps.values()];

    expect(left).toMatchObject({ id: "S-1", sessionId: ONE });
    expect(left?.endedAt).not.toBeNull();
    expect(left?.coverage?.notChecked).toHaveLength(1);
    expect(taken).toMatchObject({ id: "S-3", sessionId: THIRD, endedAt: null });
    expect(pairingOf(s, "S-3")).toBe(`${SR} ${SR1}`);
  });

  test("a Sweep a session started before it became a pair is closed, not carried into the review", () => {
    const s = new Scenario();

    s.start(FIRST);
    s.graphs = graphsOf(sweeping());

    expect(s.record(FIRST, draft("SQL injection in search"))).toBe("E-SWEEP-ABANDONED");
    expect(s.start(FIRST)).toBeNull();
    expect(pairingOf(s, "S-1")).toBeNull();
    expect([...s.book.sweeps.values()][0]?.endedAt).not.toBeNull();
    expect(pairingOf(s, "S-2")).toBe(`${SR} ${SR1}`);
    expect(s.record(FIRST, draft("SQL injection in search"))).toBeNull();
    expect(s.at(1).credits.map((c) => String(c.sweepId))).toEqual(["S-2"]);
  });

  test("a second sweep_start in the same pair is still refused while its Sweep runs", () => {
    const s = paired();

    expect(s.start(FIRST)).toBe("E-SWEEP-RUNNING");
  });
});

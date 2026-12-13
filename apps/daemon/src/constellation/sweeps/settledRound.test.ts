import { expect, test } from "bun:test";
import { Constellation, Loop, Sweep } from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import { CID, foldDecision, LEAD } from "../../engine/constellation.testing.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { agent, draft as flaw, Scenario } from "../../vulnerabilities/decider.testing.ts";
import { graphData } from "../data.ts";
import { loopedReview } from "./loop.testing.ts";
import { graphsOf, ONE } from "./testing.ts";

const PAIR = agent(ONE, "codex", "daybreak-blue");

const FIXER = agent(LEAD, "claude", "claude-opus-5-5");

/** Round 2 began after the pair's Sweep: the Loop's clock as the Host recorded it. */
const roundTwoAfter = (record: ConstellationRecord, at: string): ConstellationRecord => {
  const loops = record.graph.loops.map((loop) => {
    const encoded = Schema.encodeSync(Loop)(loop);

    return Schema.decodeSync(Loop)({
      ...encoded,
      rounds: encoded.rounds.map((r) => (r.round === 2 ? { ...r, startedAt: at } : r)),
    });
  });

  return { ...record, graph: new Constellation({ ...graphData(record.graph), loops }) };
};

/** A Sweep a Daemon before ENG-1292 recorded: its pairing carries no Round. */
const unstamped = (sweep: Sweep) => {
  const encoded = Schema.encodeSync(Sweep)(sweep);

  if (encoded.pairing == null) throw new Error("Expected a paired Sweep");

  const { round: _round, ...pairing } = encoded.pairing;

  return Schema.decodeSync(Sweep)({ ...encoded, pairing });
};

test.each([
  ["stamped", false],
  ["recorded before Round stamps", true],
] as const)(
  "ENG-1349: a fix lands on a settled Round's record while the next Round's pairs wait (%s)",
  (_name, legacy) => {
    const { events, firstDispatch } = loopedReview(2);
    const advance = events.findIndex(Predicate.isTagged("LoopRoundStarted"));
    const s = new Scenario();

    s.graphs = graphsOf(foldDecision(undefined, events.slice(0, firstDispatch)));
    expect(s.start(PAIR)).toBeNull();
    expect(s.record(PAIR, flaw("Round one finding"))).toBeNull();
    const sweep = [...s.book.sweeps.values()][0]!;

    if (legacy) s.book = { ...s.book, sweeps: new Map([[sweep.id, unstamped(sweep)]]) };

    // Round 1 accepted and Round 2 started: the pair Tasks are ready again, not dispatched.
    const waiting = foldDecision(undefined, events.slice(0, advance + 1));

    expect(waiting.graph.id).toBe(CID);
    s.graphs = graphsOf(roundTwoAfter(waiting, "2026-12-05T00:00:00.000Z"));
    expect(s.fix(FIXER, 1)).toBeNull();
  }
);

test("ENG-1349: an unstamped Sweep of the Round still running stays held", () => {
  const { record } = loopedReview(2);
  const s = new Scenario();

  s.graphs = graphsOf(record);
  expect(s.start(PAIR)).toBeNull();
  expect(s.record(PAIR, flaw("Round two finding"))).toBeNull();
  const sweep = [...s.book.sweeps.values()][0]!;

  s.book = { ...s.book, sweeps: new Map([[sweep.id, unstamped(sweep)]]) };
  expect(s.fix(FIXER, 1)).toBe("E-SWEEP-INDEPENDENT");
});

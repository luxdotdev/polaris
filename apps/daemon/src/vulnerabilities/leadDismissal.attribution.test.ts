/** Which Sweeps give a Lead its authority (ADR 0146): the Daemon's own stamps, never the Lead's own Sweeps. */
import { expect, test } from "bun:test";
import {
  Constellation,
  ConstellationHandover,
  ConstellationId,
  SessionId,
  type Sweep,
  Sweep as SweepSchema,
  SweepPairing,
  TaskId,
} from "@polaris/protocol";
import { Schema } from "effect";
import { graphData } from "../constellation/data.ts";
import { dispatched } from "../engine/constellation.testing.ts";
import { agent, draft, Scenario, WORKSPACE } from "./decider.testing.ts";
import { constellationSweeps } from "./leadDismissal.ts";

const OTHER = ConstellationId.make("c-other");

/** `dispatched()`'s worker session: its open Attempt covers every Sweep it runs. */
const WORKER = agent("worker", "claude", "claude-opus-5-5");

const encode = Schema.encodeSync(SweepSchema);

const decode = Schema.decodeSync(SweepSchema);

/** One Sweep by the worker, and the book it is in, restamped by `restamp`. */
const sweptBy = (restamp: (sweep: Sweep) => Sweep = (sweep) => sweep) => {
  const s = new Scenario();

  s.start(WORKER);
  s.record(WORKER, draft("SQL injection in the search route"));
  s.finish(WORKER);

  const [id, sweep] = [...s.book.sweeps][0]!;

  return { id, book: { ...s.book, sweeps: new Map([[id, restamp(sweep)]]) } };
};

const ours = new Constellation({ ...graphData(dispatched().graph), workspaceId: WORKSPACE });

test("an unstamped Sweep counts through the worker's open Attempt", () => {
  const { id, book } = sweptBy();

  expect(constellationSweeps(ours, book).has(id)).toBe(true);
});

test.each([
  [
    "a Loop origin",
    (sweep: Sweep) =>
      decode({ ...encode(sweep), loopOrigin: { constellationId: OTHER, taskId: "L", round: 1 } }),
  ],
  [
    "a pairing",
    (sweep: Sweep) =>
      decode({
        ...encode(sweep),
        pairing: Schema.encodeSync(SweepPairing)(
          new SweepPairing({
            constellationId: OTHER,
            taskId: TaskId.make("R"),
            worker: TaskId.make("W"),
            harness: "claude",
            model: "claude-opus-5-5",
            pairs: 2,
            partitioned: false,
          })
        ),
      }),
  ],
])(
  "%s stamped for another Constellation decides, though the worker's Attempt here is open",
  (_, restamp) => {
    const { id, book } = sweptBy(restamp);

    expect(constellationSweeps(ours, book).has(id)).toBe(false);
  }
);

test("a Sweep the Lead's own session ran never gives that Lead authority, though an Attempt of its covers it", () => {
  const { id, book } = sweptBy();

  const ledByTheSweeper = new Constellation({
    ...graphData(ours),
    leadSessionId: WORKER.sessionId,
  });

  expect(constellationSweeps(ledByTheSweeper, book).has(id)).toBe(false);
});

test("V-357: a former Lead's Sweep never gives the successor Lead authority after handover", () => {
  const { id, book } = sweptBy();
  const nextLead = SessionId.make("next-lead");
  const thirdLead = SessionId.make("third-lead");

  const handedOver = new Constellation({
    ...graphData(ours),
    leadSessionId: thirdLead,
  });

  const handovers = [
    new ConstellationHandover({
      from: WORKER.sessionId,
      to: nextLead,
      summary: "First handover.",
      revision: 2,
      at: "2026-04-20T00:01:00.000Z",
      projections: [],
      inFlight: [],
      questions: [],
      undelivered: [],
    }),
    new ConstellationHandover({
      from: nextLead,
      to: thirdLead,
      summary: "Second handover.",
      revision: 3,
      at: "2026-04-20T00:02:00.000Z",
      projections: [],
      inFlight: [],
      questions: [],
      undelivered: [],
    }),
  ];

  // Without handovers, the covering Attempt would attribute WORKER's Sweep to the Constellation.
  expect(constellationSweeps(handedOver, book).has(id)).toBe(true);
  // With handover history, WORKER was once Lead so its Sweeps never count.
  expect(constellationSweeps(handedOver, book, handovers).has(id)).toBe(false);
});

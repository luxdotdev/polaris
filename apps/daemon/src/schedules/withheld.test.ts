import { expect, test } from "bun:test";
import {
  AgentSession,
  Attempt,
  Constellation,
  Inspection,
  SessionId,
  TurnId,
} from "@polaris/protocol";
import { Schema } from "effect";
import { attemptData, graphData } from "../constellation/data.ts";
import { session as makeSession } from "../constellation/delivery/testing.ts";
import { graphsOf, ONE, sweeping } from "../constellation/sweeps/testing.ts";
import { emptyModel, type ReadModel, type SessionRecord } from "../store/model.ts";
import { scheduleWithheld } from "./withheld.ts";

const INSPECTOR = SessionId.make("inspector");

const STRANGER = SessionId.make("someone-else");

const SUB = SessionId.make("pair-one-subagent");

const ORPHAN = SessionId.make("orphan-subagent");

const subagent = (id: SessionId, parentSessionId: SessionId) =>
  Schema.decodeSync(AgentSession)({
    ...Schema.encodeSync(AgentSession)(makeSession(id)),
    subagent: {
      parentSessionId,
      parentTurnId: TurnId.make("t"),
      name: id,
      background: false,
    },
  });

const recordOf = (session: AgentSession): SessionRecord => ({
  session,
  titleLocked: false,
  turns: [],
  pending: new Map(),
  subagents: new Map(),
});

const sessionsOf = (list: ReadonlyArray<AgentSession>): ReadModel["sessions"] =>
  new Map(list.map((s) => [s.id, recordOf(s)]));

/** The paired Sweep as it runs, its first Attempt in review under a pending Inspection. */
const inspected = () => {
  const record = sweeping();
  const [first, ...rest] = record.graph.attempts;

  const reviewed = new Attempt({
    ...attemptData(first!),
    state: "review",
    inspection: new Inspection({
      id: "inspection-1",
      sessionId: INSPECTOR,
      head: "abc123",
      accept: false,
      state: "pending",
      reason: null,
      startedAt: "2026-12-10T15:00:00.000Z",
      endedAt: null,
    }),
  });

  return {
    ...record,
    graph: new Constellation({ ...graphData(record.graph), attempts: [reviewed, ...rest] }),
  };
};

// V-327: the withholding lived only in the MCP catalog; the policy now reads it from the model.
test("a pair of a running paired Sweep, its Subagent, an unfollowable chain and a pending Inspector may schedule nothing; others may", () => {
  const model = {
    ...emptyModel,
    constellations: graphsOf(inspected()),
    sessions: sessionsOf([
      makeSession(ONE),
      makeSession(INSPECTOR),
      makeSession(STRANGER),
      subagent(SUB, ONE),
      subagent(ORPHAN, SessionId.make("gone")),
    ]),
  };

  expect(scheduleWithheld(model, ONE)).toContain("paired Sweeps and works alone");
  expect(scheduleWithheld(model, SUB)).toContain("paired Sweeps and works alone");
  expect(scheduleWithheld(model, ORPHAN)).toContain("paired Sweeps and works alone");
  expect(scheduleWithheld(model, INSPECTOR)).toBe(
    "This session is an Inspector: it gives its verdict and schedules nothing."
  );
  expect(scheduleWithheld(model, STRANGER)).toBeNull();
});

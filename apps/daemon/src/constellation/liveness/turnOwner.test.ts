import { expect, test } from "bun:test";
import { DomainEvent, ReviewAction, type Turn } from "@polaris/protocol";
import {
  C,
  CID,
  G,
  LEAD,
  apply,
  dispatched,
  draft,
  planned,
  task,
} from "../../engine/constellation.testing.ts";
import { emptyModel } from "../../store/model.ts";
import { bindTurnAttempt } from "../../store/turnAttempt.ts";
import { session } from "../delivery/testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { resolveTurnOwner, type TurnOwner } from "./turnOwner.ts";

const worker = draft();

const gate = draft(G, "gate", LEAD);

const running = dispatched();

const stop = (record: typeof running, attempt: typeof worker) =>
  apply(
    record,
    C.Review.make({
      constellationId: CID,
      attemptId: attempt.id,
      revision: record.graph.attempts[0]!.revision,
      action: ReviewAction.cases.Stop.make({ reason: "Retired" }),
    })
  );

const retired = stop(running, worker);

const gating = dispatched(planned([task(G, [], "gate")]), gate);

const pastGate = stop(gating, gate);

const standalone = () => {
  const model = { ...emptyModel, constellations: new Map([[CID, pastGate]]) };
  const turn = newTurn(session(LEAD), "Check", gate.startedAt, "new");
  const event = bindTurnAttempt(model, DomainEvent.cases.TurnStarted.make({ turn }), () => null);

  if (!DomainEvent.guards.TurnStarted(event)) throw new Error("expected a Turn start");

  return event.turn;
};

const legacy = newTurn(session(worker.sessionId), "Check", worker.startedAt, "old");

const continued = () => {
  const prior = {
    ...emptyModel,
    sessions: new Map([
      [
        worker.sessionId,
        {
          session: session(worker.sessionId),
          titleLocked: false,
          turns: [legacy],
          pending: new Map(),
          subagents: new Map(),
        },
      ],
    ]),
  };

  const event = bindTurnAttempt(
    prior,
    DomainEvent.cases.TurnStarted.make({ turn: legacy }),
    () => worker.id
  );

  if (!DomainEvent.guards.TurnStarted(event)) throw new Error("expected a Turn start");

  return event.turn;
};

const cases = [
  {
    name: "bound",
    constellation: running,
    turn: { sessionId: worker.sessionId, workerAttemptId: worker.id },
    owner: { kind: "attempt", attemptId: worker.id },
  },
  {
    name: "legacy unbound",
    constellation: running,
    turn: legacy,
    owner: { kind: "ambiguous-worker" },
  },
  {
    name: "legacy reused by Continue",
    constellation: running,
    turn: continued(),
    owner: { kind: "ambiguous-worker" },
  },
  {
    name: "bound Gate on a Lead Session",
    constellation: gating,
    turn: { sessionId: LEAD, workerAttemptId: gate.id },
    owner: { kind: "attempt", attemptId: gate.id },
  },
  {
    name: "unbound Gate cannot fall back to Lead",
    constellation: gating,
    turn: { sessionId: LEAD },
    owner: { kind: "ambiguous-worker" },
  },
  {
    name: "a fresh standalone Turn after a Gate retires",
    constellation: pastGate,
    turn: standalone(),
    owner: { kind: "session" },
  },
  {
    name: "retired bound Attempt keeps its identity",
    constellation: retired,
    turn: { sessionId: worker.sessionId, workerAttemptId: worker.id },
    owner: { kind: "attempt", attemptId: worker.id },
  },
  {
    name: "retired legacy Attempt stays ambiguous",
    constellation: retired,
    turn: legacy,
    owner: { kind: "ambiguous-worker" },
  },
] satisfies ReadonlyArray<{
  name: string;
  constellation: typeof running;
  turn: Pick<Turn, "sessionId" | "workerAttemptId">;
  owner: TurnOwner;
}>;

test.each(cases)("resolves $name from durable facts", ({ constellation, turn, owner }) => {
  const model = { ...emptyModel, constellations: new Map([[CID, constellation]]) };

  expect(resolveTurnOwner(model, turn)).toEqual(owner);
});

test("a legacy mirrored worker with no local graph stays ambiguous", () => {
  expect(resolveTurnOwner(emptyModel, legacy, true)).toEqual({ kind: "ambiguous-worker" });
});

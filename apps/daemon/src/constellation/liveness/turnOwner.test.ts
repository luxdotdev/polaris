import { expect, test } from "bun:test";
import { DomainEvent, type AttemptId, type Turn } from "@polaris/protocol";
import { draft, G, LEAD } from "../../engine/constellation.testing.ts";
import { emptyModel, type ReadModel } from "../../store/model.ts";
import { patchTurn } from "../../store/patch.ts";
import { bindTurnAttempt } from "../../store/turnAttempt.ts";
import { session } from "../delivery/testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { resolveTurnOwner } from "./turnOwner.ts";

const worker = draft();

const gate = draft(G, "gate", LEAD);

const legacy = newTurn(session(LEAD), "Check", gate.startedAt, "original");

const start = (model: ReadModel, turn: Turn, attempt: AttemptId | null) => {
  const event = bindTurnAttempt(model, DomainEvent.cases.TurnStarted.make({ turn }), () => attempt);

  if (!DomainEvent.guards.TurnStarted(event)) throw new Error("expected a Turn start");

  return event.turn;
};

const withTurn = (turn: Turn): ReadModel => ({
  ...emptyModel,
  sessions: new Map([
    [
      turn.sessionId,
      {
        session: session(turn.sessionId),
        titleLocked: false,
        turns: [turn],
        pending: new Map(),
        subagents: new Map(),
      },
    ],
  ]),
});

const bound = start(emptyModel, legacy, gate.id);

const standalone = start(emptyModel, legacy, null);

test("a fresh Gate on the Lead's Session gets its worker stamp, not the Session owner's", () => {
  expect(resolveTurnOwner(bound)).toEqual({ kind: "attempt", attemptId: gate.id });
});

test("a fresh standalone Turn gets an explicit stamp, distinct from a legacy Turn with no graph", () => {
  expect(resolveTurnOwner(standalone)).toEqual({ kind: "session" });
  expect(resolveTurnOwner(legacy)).toEqual({ kind: "ambiguous-legacy" });
});

test.each([
  { name: "retired Gate", original: bound, owner: { kind: "attempt", attemptId: gate.id } },
  { name: "standalone", original: standalone, owner: { kind: "session" } },
  { name: "ambiguous legacy", original: legacy, owner: { kind: "ambiguous-legacy" } },
])(
  "Continue preserves the $name Turn's original owner under a new assignment",
  ({ original, owner }) => {
    const reopened = start(
      withTurn(original),
      patchTurn(original, { workerAttemptId: worker.id }),
      worker.id
    );

    expect(resolveTurnOwner(reopened)).toEqual(owner);
  }
);

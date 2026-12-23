import { expect, test } from "bun:test";
import { DomainEvent, type SessionState, TurnId, TurnItem } from "@polaris/protocol";
import { decideSession, stateOf } from "./session.ts";
import { deferredInput, initialSnapshot, stepModel, type Step } from "./session.testing.ts";

const options = { harness: "claude", liveCoAttach: false, switchModel: false } as const;

const reached = (steps: ReadonlyArray<Step["type"]>) => {
  let snapshot = initialSnapshot();

  for (const type of steps) snapshot = stepModel(snapshot, { type }, options).next;

  return snapshot;
};

const outcomes = new Map<string, [SessionState, string]>([
  ["start", ["working", "wait"]],
  ["start,requestApproval", ["needs-you", "wait"]],
  ["start,complete", ["idle", "working"]],
  ["start,failTurn", ["failed", "starting"]],
  ["start,exit", ["dormant", "starting"]],
  ["start,complete,archive", ["archived", "the session is Archived"]],
  ["start,complete,openTerminal", ["in-terminal", "the session is In Terminal; return it first"]],
]);

test.each([
  ["start"],
  ["start", "requestApproval"],
  ["start", "complete"],
  ["start", "failTurn"],
  ["start", "exit"],
  ["start", "complete", "archive"],
  ["start", "complete", "openTerminal"],
] satisfies Array<Array<Step["type"]>>)(
  "deferred delivery obeys the Session machine at %j",
  (...steps) => {
    const snapshot = reached(steps);
    const record = snapshot.machine.context.record!;
    const [state, outcome] = outcomes.get(steps.join(","))!;
    expect(record.session.state).toBe(state);
    const input = deferredInput(snapshot);

    if (input.type !== "turn.deliver") throw new Error("Wrong input");
    const target = TurnId.make("t0");
    expect(input.targetTurnId).toBe(target);
    const decision = decideSession(record, input);
    expect(decision.rejection).toBeNull();

    if (outcome === "wait") {
      expect(decision.events).toEqual([]);
      expect(decision.effects).toEqual([{ type: "waitForTurn", turnId: target }]);
      expect(stateOf(decision.next)).toBe(state);
    } else if (outcome === "working" || outcome === "starting") {
      expect(
        decision.events
          .filter(DomainEvent.guards.TurnStarted)
          .map(({ turn }) => ({ id: turn.id, index: turn.index, prompt: turn.prompt }))
      ).toEqual([{ id: input.turn.id, index: 1, prompt: "model" }]);
      expect(stateOf(decision.next)).toBe(outcome);
    } else {
      expect(decision.events).toEqual([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: record.session.id,
          turnId: target,
          subagentId: null,
          item: TurnItem.cases.UserMessage.make({ id: `refused:${input.turn.id}`, text: "model" }),
        }),
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: record.session.id,
          turnId: target,
          subagentId: null,
          item: TurnItem.cases.Error.make({
            id: `refusal:${input.turn.id}`,
            message: `Could not deliver the queued prompt: ${outcome}`,
          }),
        }),
      ]);
      expect(decision.effects).toEqual([]);
      expect(stateOf(decision.next)).toBe(state);
    }
  }
);

test("terminal refusal overrides waiting and is recorded by the machine without changing lifecycle", () => {
  const snapshot = reached(["start"]);
  const record = snapshot.machine.context.record!;
  const decision = decideSession(record, deferredInput(snapshot, "the Harness exited"));
  expect(decision.effects).toEqual([]);
  expect(stateOf(decision.next)).toBe(record.session.state);
  expect(
    decision.events
      .filter(DomainEvent.guards.TurnItemCompleted)
      .flatMap((e) => (TurnItem.guards.Error(e.item) ? [e.item.message] : []))
  ).toEqual(["Could not deliver the queued prompt: the Harness exited"]);
});

test("a deleted Session records refusal items without recreating its lifecycle", () => {
  const decision = decideSession(undefined, deferredInput(reached(["start"]), "deleted"));
  expect(decision.events.filter(DomainEvent.guards.TurnItemCompleted)).toHaveLength(2);
  expect(decision.events.filter(DomainEvent.guards.SessionCreated)).toHaveLength(0);
  expect(decision.effects).toEqual([]);
  expect(stateOf(decision.next)).toBe("new");
});

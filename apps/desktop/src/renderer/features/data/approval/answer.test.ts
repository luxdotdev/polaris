import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { isUnhandled, transition } from "xstate";
import {
  APPROVAL_ANSWER_STATES,
  type ApprovalAnswerEvent,
  approvalAnswerMachine,
  type ApprovalAnswerSnapshot,
  ApprovalCardView,
  approvalCardViewOf,
  APPROVED,
  DENIED,
} from "./answer.ts";

const EVENTS: ReadonlyArray<ApprovalAnswerEvent> = [
  { type: "send", answer: "approved", auto: false },
  { type: "send", answer: "denied", auto: false },
  { type: "send", answer: "approved", auto: true },
  { type: "accept" },
  { type: "refuse" },
];

const walk = walkMachine(approvalAnswerMachine, { events: EVENTS });

const step = (state: ApprovalAnswerSnapshot, event: ApprovalAnswerEvent) => {
  const result = transition(approvalAnswerMachine, state, event);

  return isUnhandled(state, result) ? state : result[0];
};

describe("approvalAnswerMachine graph walk (03-10)", () => {
  test("reaches open, sending, accepted and refused", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(new Set(APPROVAL_ANSWER_STATES));
  });

  test("a send is taken exactly from open, or from refused when the user sends it", () => {
    for (const state of walk.states)
      for (const event of EVENTS.filter((e) => e.type === "send")) {
        const taken = step(state, event).value === "sending" && state.value !== "sending";
        const may = state.value === "open" || (state.value === "refused" && !event.auto);

        expect([state.value, event, taken]).toEqual([state.value, event, may]);
      }
  });

  test("only an answer in flight is accepted or refused, and accepted is final", () => {
    for (const edge of walk.edges) {
      if (edge.nextState.value === "accepted" && edge.state.value !== "accepted")
        expect([edge.state.value, edge.event.type]).toEqual(["sending", "accept"]);

      if (edge.nextState.value === "refused" && edge.state.value !== "refused")
        expect([edge.state.value, edge.event.type]).toEqual(["sending", "refuse"]);

      if (edge.state.value === "accepted") expect(edge.nextState).toBe(edge.state);
    }
  });
});

describe("approvalCardViewOf (03-10)", () => {
  const domains = {
    state: APPROVAL_ANSWER_STATES,
    answer: ["approved", "denied", null],
    auto: [false, true],
    alreadyApproved: [false, true],
    forUser: [false, true],
  } as const;

  test("Deny and Approve show exactly while nothing is in flight or taken and no answer is due for the user", () => {
    forEveryCombination(domains, (input) => {
      const asking = ApprovalCardView.$is("Asking")(approvalCardViewOf(input));

      expect(asking).toBe(input.state === "refused" || (input.state === "open" && !input.forUser));
    });
  });

  test("a settled line shows exactly once the Host took the answer, and says Denied only beside an unapproved target", () => {
    forEveryCombination(domains, (input) => {
      const view = approvalCardViewOf(input);
      const line = ApprovalCardView.$is("Settled")(view) ? view.line : null;

      expect(line !== null).toBe(input.state === "accepted");
      expect(line === DENIED).toBe(
        input.state === "accepted" && input.answer === "denied" && !input.alreadyApproved
      );
      expect(line === APPROVED).toBe(input.state === "accepted" && input.answer !== "denied");
    });
  });

  test("a problem shows exactly after a refusal, and says the answer was for the user exactly when it was", () => {
    forEveryCombination(domains, (input) => {
      const view = approvalCardViewOf(input);
      const problem = ApprovalCardView.$is("Asking")(view) ? view.problem : null;

      expect(problem !== null).toBe(input.state === "refused");

      if (problem !== null)
        expect(problem.startsWith("Approved already")).toBe(input.auto || input.answer === null);
    });
  });

  test("Approving or Denying shows exactly while the user's own answer is in flight", () => {
    forEveryCombination(domains, (input) => {
      const view = approvalCardViewOf(input);
      const line = ApprovalCardView.$is("Sending")(view) ? view.line : null;
      const own = line === "Approving…" || line === "Denying…";

      expect(own).toBe(input.state === "sending" && !input.auto && input.answer !== null);
    });
  });
});

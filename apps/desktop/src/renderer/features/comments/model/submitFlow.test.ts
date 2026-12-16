import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { submitMachine, SubmitView, submitViewOf } from "./submitFlow.ts";

const EVENTS = [
  { type: "open" },
  { type: "close" },
  { type: "choose", event: "approve" },
  { type: "submit" },
  { type: "discard" },
  { type: "succeed" },
  { type: "fail", message: "GitHub is offline" },
] as const;

const walk = walkMachine(submitMachine, { events: [...EVENTS] });

const busy = (value: string) => value === "submitting" || value === "discarding";

test("every phase of the popover is reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(
    new Set(["closed", "form", "submitting", "discarding"])
  );
});

test("a request goes out exactly from the form, and nothing else starts while one is in flight", () => {
  for (const { state, event, nextState } of walk.edges) {
    const starts = !busy(state.value) && busy(nextState.value);

    expect(starts).toBe(
      state.value === "form" && (event.type === "submit" || event.type === "discard")
    );

    if (busy(state.value) && event.type !== "succeed" && event.type !== "fail")
      expect(nextState).toBe(state);
  }
});

test("the popover closes exactly on Close from the form or a request GitHub took", () => {
  for (const { state, event, nextState } of walk.edges)
    expect(state.value !== "closed" && nextState.value === "closed").toBe(
      (state.value === "form" && event.type === "close") ||
        (busy(state.value) && event.type === "succeed")
    );
});

test("a refused submit or discard shows in the form, and only there", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (busy(state.value) && event.type === "fail")
      expect([nextState.value, nextState.context.error]).toEqual(["form", "GitHub is offline"]);

    if (nextState.value !== "form") expect(nextState.context.error).toBeNull();
  }
});

test("Submit is offered exactly on an open pull request's form with nothing in flight and nothing in the way", () => {
  forEveryCombination(
    {
      phase: ["closed", "form", "submitting", "discarding"],
      pull: ["loading", "failed", "open", "merged", "closed"],
      problem: [null, "You can’t approve this pull request"],
    },
    (input) => {
      const view = submitViewOf(input);
      const sendable = SubmitView.$is("Form")(view) && view.blocked === null;

      expect(sendable).toBe(
        input.phase === "form" && input.pull === "open" && input.problem === null
      );
    }
  );
});

test("the trigger is disabled exactly while closed on a pull request that can't take a review, and an open popover never loses a request in flight", () => {
  forEveryCombination(
    {
      phase: ["closed", "form", "submitting", "discarding"],
      pull: ["loading", "failed", "open", "merged", "closed"],
      problem: [null, "Write a comment first"],
    },
    (input) => {
      const view = submitViewOf(input);

      expect(SubmitView.$is("Unavailable")(view)).toBe(
        input.phase === "closed" && input.pull !== "open"
      );
      expect(SubmitView.$is("Ready")(view)).toBe(input.phase === "closed" && input.pull === "open");
      expect(SubmitView.$is("Gone")(view)).toBe(input.phase === "form" && input.pull !== "open");

      if (busy(input.phase)) expect(SubmitView.$is("Form")(view)).toBe(true);
    }
  );
});

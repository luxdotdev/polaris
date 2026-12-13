import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { publishMachine } from "./publishFlow.ts";

const EVENTS = [
  { type: "open" },
  { type: "close" },
  { type: "publish" },
  { type: "succeed" },
  { type: "fail", message: "refused" },
] as const;

const walk = walkMachine(publishMachine, { events: [...EVENTS] });

const publishes = (actions: ReadonlyArray<{ readonly kind?: string }>) =>
  actions.filter((a) => a.kind === "emit").length;

test("every phase of a publish is reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(
    new Set(["closed", "confirming", "publishing"])
  );
});

test("the confirm closes exactly on Cancel from confirming or a publish that landed", () => {
  for (const { state, event, nextState } of walk.edges)
    expect(state.value !== "closed" && nextState.value === "closed").toBe(
      (state.value === "confirming" && event.type === "close") ||
        (state.value === "publishing" && event.type === "succeed")
    );
});

test("a publish is sent exactly when Publish is pressed in the confirm", () => {
  for (const { state, event, actions } of walk.edges)
    expect(publishes(actions)).toBe(
      state.value === "confirming" && event.type === "publish" ? 1 : 0
    );
});

test("a failed publish shows its error in the confirm, and no other phase holds one", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (state.value === "publishing" && event.type === "fail")
      expect([nextState.value, nextState.context.error]).toEqual(["confirming", "refused"]);

    if (nextState.value !== "confirming") expect(nextState.context.error).toBeNull();

    if (state.value === "closed" && event.type === "open")
      expect(nextState.context.error).toBeNull();
  }
});

import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { chipMenuMachine } from "./menu.ts";

const walk = walkMachine(chipMenuMachine, {
  events: [
    { type: "open" },
    { type: "ask", about: "c1@t0:Discard 2 changed files?" },
    { type: "ask", about: "c1@t1:Discard 2 changed files?" },
    { type: "keep" },
    { type: "close" },
  ],
});

test("closing the menu, however it closes, forgets the question (08-6)", () => {
  for (const edge of walk.edges.filter((e) => e.event.type === "close")) {
    expect(edge.nextState.value).toBe("closed");
    expect(edge.nextState.context.asked).toBeNull();
  }
});

test("a question is held exactly while asking, and names the blocker asked about", () => {
  for (const state of walk.states) {
    expect(state.context.asked !== null).toBe(state.value === "asking");
  }

  for (const edge of walk.edges.filter((e) => e.event.type === "ask")) {
    expect(edge.nextState.value).toBe("asking");
    expect(edge.nextState.context.asked).toBe(edge.event.type === "ask" ? edge.event.about : null);
  }
});

test("'Keep them' goes back to the open menu", () => {
  for (const edge of walk.edges.filter((e) => e.event.type === "keep")) {
    expect(edge.nextState.value).toBe(edge.state.value === "asking" ? "open" : edge.state.value);
  }
});

import { describe, expect, test } from "bun:test";
import { walkMachine } from "@polaris/view-state/testing";
import { type ArrivalEvent, arrivalMachine, liveTurn } from "./arrival.ts";

const LATEST = [
  null,
  { id: "t1", working: true },
  { id: "t1", working: false },
  { id: "t2", working: true },
  { id: "t2", working: false },
] as const;

const EVENTS: ReadonlyArray<ArrivalEvent> = [false, true].flatMap((synchronized) =>
  LATEST.map((latest): ArrivalEvent => ({ type: "seen", synchronized, latest }))
);

const walk = walkMachine(arrivalMachine, { events: EVENTS });

describe("the rail's arrival machine, over every reachable state", () => {
  test("it reaches watching both with a baseline and without one", () => {
    const watching = walk.states.filter((s) => s.value === "watching");

    expect(watching.some((s) => s.context.baseline === null)).toBe(true);
    expect(watching.some((s) => s.context.baseline !== null)).toBe(true);
  });

  test("once watching, nothing moves the baseline: not a reconnect, not a new Turn", () => {
    for (const { state, nextState } of walk.edges)
      if (state.value === "watching") expect(nextState).toBe(state);
  });

  test("the feed catching up fixes as baseline exactly a Turn already over that the rail never saw working", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "arriving" || !event.synchronized) continue;
      const { latest } = event;
      const over = latest !== null && !latest.working && latest.id !== state.context.sawWorking;

      expect(nextState.value).toBe("watching");
      expect(nextState.context.baseline === null).toBe(!over);
    }
  });

  test("no Turn is live before the baseline is fixed, and the baseline itself is never live", () => {
    for (const s of walk.states) {
      for (const id of ["t1", "t2"]) {
        const live = liveTurn(s, id);

        if (s.value === "arriving") expect(live).toBeNull();
        else expect(live === null).toBe(id === s.context.baseline);
      }
    }
  });
});

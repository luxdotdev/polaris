import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { commitRunMachine, NO_ANSWER, type RunEvent } from "./commitRun.ts";

const EVENTS: ReadonlyArray<RunEvent> = [
  { type: "start", at: 1 },
  { type: "output", text: "lint…\n" },
  { type: "committed" },
  { type: "failed", exitCode: 1 },
  { type: "ended", error: null },
  { type: "ended", error: "link dropped" },
  { type: "clean" },
];

const walk = walkMachine(commitRunMachine, {
  events: EVENTS,
  // Output grows the context without bound: two lines are enough to see it kept.
  eventsIn: (s) =>
    s.context.output.length > 12 ? EVENTS.filter((e) => e.type !== "output") : EVENTS,
});

describe("a Commit box's run (04-8), over every reachable state", () => {
  test("no state is stuck: running and failed each step to idle", () => {
    for (const value of ["running", "failed"])
      expect(walk.edges.some((e) => e.state.value === value && e.nextState.value === "idle")).toBe(
        true
      );
  });

  test("a feed's end leaves running exactly when nothing said how it went, and says so", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "ended") continue;

      if (state.value !== "running") {
        expect(nextState).toBe(state);
        continue;
      }

      expect(nextState.value).toBe("failed");
      expect(nextState.context.output.endsWith(event.error ?? NO_ANSWER)).toBe(true);
    }
  });

  test("a start runs exactly when no run is running, and clean clears only a failure", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type === "start")
        expect(nextState.value === "running" && nextState !== state).toBe(
          state.value !== "running"
        );

      if (event.type === "clean")
        expect(nextState.value).toBe(state.value === "failed" ? "idle" : state.value);
    }
  });
});

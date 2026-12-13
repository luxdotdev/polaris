import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { commitRunMachine, NO_ANSWER, type RunEvent } from "./commitRun.ts";

/** Two commits' feeds: attempt 2 starts after attempt 1 settled, and 1's late events still come. */
const EVENTS: ReadonlyArray<RunEvent> = [1, 2]
  .flatMap((attempt): ReadonlyArray<RunEvent> => [
    { type: "start", attempt, at: attempt },
    { type: "output", attempt, text: "lint…\n" },
    { type: "committed", attempt },
    { type: "failed", attempt, exitCode: 1 },
    { type: "ended", attempt, error: null },
    { type: "ended", attempt, error: "link dropped" },
  ])
  .concat([{ type: "clean" }]);

const FEED = new Set(["output", "committed", "failed", "ended"]);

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
      if (event.type !== "ended" || event.attempt !== state.context.attempt) continue;

      if (state.value !== "running") {
        expect(nextState).toBe(state);
        continue;
      }

      expect(nextState.value).toBe("failed");
      expect(nextState.context.output.endsWith(event.error ?? NO_ANSWER)).toBe(true);
    }
  });

  test("a feed's event for another attempt than the run's changes nothing", () => {
    let fenced = 0;

    for (const { state, event, nextState } of walk.edges) {
      if (!FEED.has(event.type) || !("attempt" in event)) continue;

      if (event.attempt !== state.context.attempt) {
        fenced += 1;
        expect(nextState).toBe(state);
      } else if (state.value === "running") expect(nextState).not.toBe(state);
    }

    // The walk reaches a run of attempt 2 that attempt 1's feed still speaks to.
    expect(
      walk.edges.some(
        (e) =>
          e.state.value === "running" &&
          e.state.context.attempt === 2 &&
          FEED.has(e.event.type) &&
          "attempt" in e.event &&
          e.event.attempt === 1
      )
    ).toBe(true);
    expect(fenced).toBeGreaterThan(0);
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

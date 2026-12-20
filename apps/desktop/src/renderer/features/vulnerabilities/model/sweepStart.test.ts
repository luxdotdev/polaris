/** The Start a sweep form's view (15-9) over every start, runner, availability and Host. */
import { ACTION_STATES } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { startSweepViewOf, SweepPrimary, SweepStatus } from "./sweepStart.ts";

const DOMAINS = {
  start: ACTION_STATES,
  hasRunner: [false, true],
  checking: [false, true],
  away: [false, true],
};

/** Whether a click on the primary does something: starts a Sweep or opens a new session. */
const acts = (primary: SweepPrimary) =>
  (SweepPrimary.$is("Start")(primary) || SweepPrimary.$is("NewSession")(primary)) &&
  !primary.disabled;

test("the primary acts exactly when nothing is out or started, the Host is here, and it knows its runner", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { primary } = startSweepViewOf(input);
    const settledOrIdle = input.start === "idle" || input.start === "failed";

    expect(acts(primary)).toBe(
      settledOrIdle && !input.away && (input.hasRunner || !input.checking)
    );
  });
});

test("New session is offered exactly when no runner exists and the Host has said so", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { primary } = startSweepViewOf(input);
    const settledOrIdle = input.start === "idle" || input.start === "failed";

    expect(SweepPrimary.$is("NewSession")(primary)).toBe(
      settledOrIdle && !input.hasRunner && !input.checking
    );
  });
});

test("a status line speaks only for the start that settled, never over one still out", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { status } = startSweepViewOf(input);

    expect(SweepStatus.$is("Started")(status)).toBe(input.start === "done");
    expect(SweepStatus.$is("Failed")(status)).toBe(input.start === "failed");
  });
});

test("a start out shows Starting and a settled one Started, whatever the runner and Host", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { primary, status } = startSweepViewOf(input);

    expect(SweepPrimary.$is("Starting")(primary)).toBe(input.start === "pending");
    expect(SweepPrimary.$is("Started")(primary)).toBe(input.start === "done");
    expect(SweepStatus.$is("None")(status)).toBe(
      input.start === "idle" || input.start === "pending"
    );
  });
});

test("Checking shows exactly while nothing is out, no session gives a runner and the Host hasn't said", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { primary } = startSweepViewOf(input);
    const settledOrIdle = input.start === "idle" || input.start === "failed";

    expect(SweepPrimary.$is("Checking")(primary)).toBe(
      settledOrIdle && !input.hasRunner && input.checking
    );
  });
});

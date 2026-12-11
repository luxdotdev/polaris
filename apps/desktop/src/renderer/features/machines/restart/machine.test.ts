import { renderEach, walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { isUnhandled, transition } from "xstate";
import type { RestartPreviewView } from "../../../../shared/restart.ts";
import {
  type Back,
  isRestartBusy,
  RESTART_STEPS,
  type RestartEvent,
  restartMachine,
  type RestartSnapshot,
  restartStateOf,
} from "./machine.ts";
import type { Failed } from "./model.ts";

const PREVIEW: RestartPreviewView = {
  available: true,
  unavailableReason: null,
  interrupts: {
    workingSessions: [{ sessionId: "s1", title: "Run tests", harness: "claude", turn: 2 }],
    terminals: 0,
    pendingApprovals: 0,
  },
};

const BACK: Back = {
  outcome: "back",
  manager: "launchd",
  command: "launchctl kickstart -k gui/501/dev.lux.polaris",
  previousStartedAt: null,
  startedAt: "2026-10-30T12:00:00.000Z",
  interruptedTurns: 1,
};

const FAILED: Failed = {
  outcome: "failed",
  stage: "start",
  message: "the daemon on This Mac didn't come back",
  manager: "launchd",
  command: "launchctl kickstart -k gui/501/dev.lux.polaris",
  output: "Could not find service",
  exitCode: 113,
  reinstall: false,
};

const EVENTS: ReadonlyArray<RestartEvent> = [
  { type: "begin", attempt: 1 },
  { type: "begin", attempt: 2 },
  ...[1, 2].flatMap((attempt): ReadonlyArray<RestartEvent> => [
    { type: "previewConfirm", attempt, preview: PREVIEW },
    { type: "previewRun", attempt, stoppedAt: 1000, turns: 0 },
    { type: "previewCancel", attempt },
    { type: "confirm", attempt, stoppedAt: 1000, turns: 1 },
    { type: "back", attempt, result: BACK, at: 2000 },
    { type: "fail", attempt, result: FAILED },
    { type: "abort", attempt },
  ]),
  { type: "cancel" },
  { type: "dismiss" },
  { type: "dismissBack" },
];

const walk = walkMachine(restartMachine, { events: EVENTS });

const handled = (state: RestartSnapshot, event: RestartEvent) =>
  !isUnhandled(state, transition(restartMachine, state, event));

describe("restartMachine, over every reachable state (07-1)", () => {
  test("reaches all six states: idle, previewing, confirm, restarting, back and failed", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(new Set(RESTART_STEPS));
  });

  test("begin is ignored while previewing, confirming or restarting", () => {
    for (const state of walk.states.filter((s) => isRestartBusy(restartStateOf(s))))
      expect(handled(state, { type: "begin", attempt: 9 })).toBe(false);
  });

  test("cancel and dismiss never leave previewing or restarting", () => {
    for (const state of walk.states.filter(
      (s) => s.value === "previewing" || s.value === "restarting"
    )) {
      expect(handled(state, { type: "cancel" })).toBe(false);
      expect(handled(state, { type: "dismiss" })).toBe(false);
      expect(handled(state, { type: "dismissBack" })).toBe(false);
    }
  });

  test("leaving the page (dismissBack) clears only back and never touches failed or busy states", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "dismissBack") continue;

      if (state.value === "back") expect(nextState.value).toBe("idle");
      else expect(handled(state, event)).toBe(false);
    }
  });

  test("failed can always be dismissed back to idle, even when reinstall is false", () => {
    for (const state of walk.states.filter((s) => s.value === "failed")) {
      const [next] = transition(restartMachine, state, { type: "dismiss" });

      expect(next.value).toBe("idle");
    }
  });

  test("async preview and restart replies count only for the matching attempt in the matching state", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (
        event.type === "previewConfirm" ||
        event.type === "previewRun" ||
        event.type === "previewCancel"
      ) {
        const expected = state.value === "previewing" && state.context.attempt === event.attempt;

        expect(handled(state, event)).toBe(expected);
      }

      if (event.type === "back" || event.type === "fail" || event.type === "abort") {
        const expected = state.value === "restarting" && state.context.attempt === event.attempt;

        expect(handled(state, event)).toBe(expected);

        if (!expected) expect(nextState.value).toBe(state.value);
      }
    }
  });

  test("every reachable snapshot projects cleanly to its matching RestartState step", () => {
    for (const { snapshot, rendered } of renderEach(walk, restartStateOf))
      expect(rendered.step).toBe(snapshot.value);
  });
});

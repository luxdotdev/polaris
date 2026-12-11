import { describe, expect, test } from "bun:test";
import { AcceptBranch, type AcceptPlan, type SessionId, type TurnId } from "@polaris/protocol";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { isUnhandled, transition } from "xstate";
import type { Plain } from "../../../store/plain.ts";
import type { AcceptOutcome, AcceptProgress, AcceptRequest } from "./flow.ts";
import { NO_PROGRESS } from "./flow.ts";
import { type Loaded, PanelView, panelViewOf } from "./panel.ts";
import { acceptRunMachine, RUN_STATES, type RunEvent, type RunSnapshot, type Sent } from "./run.ts";

const request: AcceptRequest = {
  // SAFETY: session ids are branded strings; any one names the session here.
  sessionId: "s1" as SessionId,
  // SAFETY: Turn ids are branded strings; any one names the Turn here.
  throughTurnId: "t1" as TurnId,
  revertLaterTurns: false,
  branch: AcceptBranch.cases.Current.make({}),
  granularity: "single",
  title: "Serve on one port",
  body: "",
  turnTitles: ["Serve"],
  push: true,
  pull: null,
};

const sent: Sent = { request, end: "push", account: "Pushes with this host's git credentials" };

const progress = (done: AcceptProgress["done"]): AcceptProgress => ({ ...NO_PROGRESS, done });

/** Each way a run ends: through, or failing at the commit or at the push. */
const OUTCOMES: ReadonlyArray<AcceptOutcome> = [
  { ok: true, progress: progress(["accept", "commit", "push"]) },
  { ok: false, step: "commit", message: "no changes", progress: progress(["accept"]) },
  { ok: false, step: "push", message: "rejected", progress: progress(["accept", "commit"]) },
];

/** Two attempts, so a step or an outcome for the other one is tried in every state. */
const EVENTS: ReadonlyArray<RunEvent> = [1, 2].flatMap((attempt): ReadonlyArray<RunEvent> => [
  { type: "submit", attempt, sent },
  { type: "step", attempt, step: "push" },
  ...OUTCOMES.map((outcome): RunEvent => ({ type: "finish", attempt, outcome })),
]);

const walk = walkMachine(acceptRunMachine, { events: EVENTS });

const handled = (state: RunSnapshot, event: RunEvent) =>
  !isUnhandled(state, transition(acceptRunMachine, state, event));

describe("the Accept run, over every reachable state", () => {
  test("it reaches idle, running, failed and done", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(new Set(RUN_STATES));
  });

  test("a submit while running or once done is ignored, so nothing runs twice", () => {
    for (const state of walk.states.filter((s) => s.value === "running" || s.value === "done"))
      for (const attempt of [1, 2, 3])
        expect(handled(state, { type: "submit", attempt, sent })).toBe(false);
  });

  test("once done, nothing moves it", () => {
    for (const { state, event } of walk.edges.filter((e) => e.state.value === "done"))
      expect(handled(state, event)).toBe(false);
  });

  test("a step or an outcome counts only while running, and only for the attempt running", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type === "submit") continue;
      const counts = state.value === "running" && state.context.attempt === event.attempt;

      expect(handled(state, event)).toBe(counts);

      if (!counts) expect(nextState).toBe(state);
    }
  });

  test("trying again resumes at the step that failed, with the progress it kept", () => {
    const retries = walk.edges.filter(
      (e) => e.state.value === "failed" && e.event.type === "submit"
    );

    expect(retries.length).toBeGreaterThan(0);

    for (const { state, nextState } of retries) {
      expect(nextState.value).toBe("running");
      expect(nextState.context.progress).toBe(state.context.progress);
      expect(nextState.context.step).toBe(state.context.step);
      expect(nextState.context.message).toBeNull();
    }
  });

  test("a first submit starts from nothing done", () => {
    for (const { nextState } of walk.edges.filter(
      (e) => e.state.value === "idle" && e.event.type === "submit"
    ))
      expect([nextState.value, nextState.context.step, nextState.context.progress]).toEqual([
        "running",
        "accept",
        NO_PROGRESS,
      ]);
  });
});

// SAFETY: the view passes the plan through without reading it.
const somePlan = {} as Plain<AcceptPlan>;

const PLANS: Readonly<Record<"loading" | "ready" | "failed", Loaded<Plain<AcceptPlan>>>> = {
  loading: { kind: "loading" },
  ready: { kind: "ready", value: somePlan },
  failed: { kind: "failed", message: "unreadable" },
};

const planIn = (kind: keyof typeof PLANS) => (kind === "ready" ? somePlan : null);

/** The view a run state shows: the run wins over the plan once it started. */
const EXPECTED = {
  running: "Running",
  failed: "RunFailed",
  done: "Done",
} as const;

const IDLE_VIEW = { loading: "Reading", ready: "Ready", failed: "PlanFailed" } as const;

describe("the panel's view, for every run state and every plan", () => {
  test("the run decides the footer and the steps; the plan only what is around them", () => {
    forEveryCombination({ run: walk.states, plan: ["loading", "ready", "failed"] }, (input) => {
      const view = panelViewOf(PLANS[input.plan], input.run);
      const { value, context } = input.run;

      expect(view._tag).toBe(value === "idle" ? IDLE_VIEW[input.plan] : EXPECTED[value]);

      PanelView.$match(view, {
        Reading: () => undefined,
        PlanFailed: () => undefined,
        Ready: () => undefined,
        Done: ({ progress }) => expect(progress).toBe(context.progress),
        Running: ({ step, sent, plan }) =>
          expect([step, sent, plan]).toEqual([context.step, context.sent, planIn(input.plan)]),
        RunFailed: ({ step, sent, plan, message }) =>
          expect([step, sent, plan, message]).toEqual([
            context.step,
            context.sent,
            planIn(input.plan),
            context.message,
          ]),
      });
    });
  });
});

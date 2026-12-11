import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { Predicate } from "effect";
import { describe, expect, test } from "bun:test";
import type { Preview } from "./coordinator.ts";
import type { DraftGroup } from "./group.ts";
import { needsUser } from "./lifetime.ts";
import {
  IDLE,
  isBusy,
  type PhaseEvent,
  type RefactorPhase,
  refactorPhaseMachine,
} from "./phase.ts";
import { doc, proposal } from "./testing.ts";
import { type RefactorInput, refactorViewOf } from "./view.ts";

/** Two tries, so an answer for the other one is tried in every state. */
const EVENTS: ReadonlyArray<PhaseEvent> = [1, 2].flatMap((attempt): ReadonlyArray<PhaseEvent> => [
  { type: "offer", attempt },
  { type: "act", attempt },
  { type: "restore", attempt },
  { type: "settle", attempt },
]);

const walk = walkMachine(refactorPhaseMachine, { events: EVENTS });

describe("the refactor phase, over every reachable state (05-6)", () => {
  test("it reaches every phase", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(
      new Set(["idle", "previewing", "working", "restoring"])
    );
  });

  test("nothing starts while a preview is prepared or an action runs", () => {
    for (const { state, event, nextState } of walk.edges)
      if (isBusy(state) && event.type !== "settle") expect(nextState).toBe(state);
  });

  test("a restore yields to what the user starts, and its own answer then lands nowhere", () => {
    const into = { offer: "previewing", act: "working", restore: "restoring" } as const;

    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "restoring" || event.type === "settle") continue;
      expect(nextState.value).toBe(into[event.type]);
      expect(nextState.context.attempt).toBe(event.attempt);
    }
  });

  test("an answer settles only the try it answers", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "settle") continue;
      const mine = state.value !== "idle" && state.context.attempt === event.attempt;

      expect(nextState.value).toBe(mine ? "idle" : state.value);
    }
  });
});

const phaseIn = (value: RefactorPhase["value"]): RefactorPhase => {
  const found = walk.states.find((s) => s.value === value);

  if (found === undefined) throw new Error(`no ${value} phase`);

  return found;
};

const PREVIEW: Preview = {
  proposal: proposal(),
  originals: [doc("/a"), doc("/b")],
  documents: [doc("/a"), doc("/b")],
  touched: ["/a", "/b"],
  fingerprint: "f".repeat(64),
};

const group = (state: DraftGroup["state"], touched: string[]): DraftGroup => ({
  format: 2,
  id: "group",
  operationId: "operation",
  hostKey: "host",
  revision: 0,
  updatedAt: 0,
  fingerprint: "f".repeat(64),
  proposal: proposal(),
  originals: touched.map((path) => doc(path)),
  documents: touched.map((path) => doc(path)),
  touched,
  state,
  outcome: null,
  message: "",
});

const DOMAIN = {
  phase: ["idle", "previewing", "working", "restoring"] as const,
  preview: [false, true],
  group: ["none", "needs-user", "settled"] as const,
  error: [false, true],
  errorWhileAway: [false, true],
  restoreError: [false, true],
};

type Input = {
  readonly [K in keyof typeof DOMAIN]: (typeof DOMAIN)[K][number];
};

const stateOf = (input: Input): RefactorInput => ({
  phase: input.phase === "idle" ? IDLE : phaseIn(input.phase),
  preview: input.preview ? PREVIEW : null,
  group:
    input.group === "none"
      ? null
      : group(input.group === "needs-user" ? "partial" : "applied", ["/a", "/b"]),
  error: input.error ? "Error: The Host refused." : null,
  errorWhileAway: input.errorWhileAway,
  restoreError: input.restoreError ? "Error: Couldn't load recovery." : null,
});

test("the preview shows exactly while one is offered, its failure worded by what happened (06-1)", () => {
  forEveryCombination(DOMAIN, (input) => {
    const { preview } = refactorViewOf(stateOf(input));

    expect(Predicate.isTagged(preview, "Shown")).toBe(input.preview);

    if (!Predicate.isTagged(preview, "Shown")) return;
    expect(preview.busy).toBe(input.phase === "previewing" || input.phase === "working");
    // The words follow what happened, not the connection at render; a failed restore has none.
    expect(preview.failure).toBe(!input.error ? "none" : input.errorWhileAway ? "away" : "changed");
  });
});

test("the strip shows each state exactly when the controller's state says so (06-1)", () => {
  forEveryCombination(DOMAIN, (input) => {
    const state = stateOf(input);
    const { strip } = refactorViewOf(state);
    const open = !input.preview && input.phase !== "previewing";
    const needs = state.group !== null && needsUser(state.group);
    const failed = input.error || input.restoreError;
    const busy = input.phase === "previewing" || input.phase === "working";

    // Something always shows while a preview is prepared.
    expect(Predicate.isTagged(strip, "Preparing")).toBe(
      input.phase === "previewing" && !input.preview
    );
    expect(Predicate.isTagged(strip, "Recovery")).toBe(open && needs);

    // A failure beside a group stays with it; alone, it has its own strip. Neither acts while busy.
    if (Predicate.isTagged(strip, "Recovery")) {
      expect(strip.error !== null).toBe(failed);
      expect(strip.busy).toBe(busy);
    }

    expect(Predicate.isTagged(strip, "Failure")).toBe(open && !needs && failed);

    if (Predicate.isTagged(strip, "Failure")) expect(strip.busy).toBe(busy);
  });
});

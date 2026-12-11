/** Tab completion's model well (12-11): the view over every input. */
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Option } from "effect";
import { canConfigure, type Phase, type WellFailure, WellView, wellViewOf } from "./managedView.ts";

const PHASES: ReadonlyArray<Phase | null> = [null, "Absent", "Downloading", "Serving", "Failed"];

const FAILURES: ReadonlyArray<WellFailure | null> = [
  null,
  { message: "no space left", phase: "Absent" },
  { message: "folder unwritable", phase: "Serving" },
  { message: "unreachable", phase: null },
];

const DOMAINS = {
  connected: [false, true],
  phase: PHASES,
  acting: [false, true],
  saving: [false, true],
  failure: FAILURES,
  preferencesLoaded: [false, true],
};

const failureOf = (view: WellView) =>
  WellView.$match(view, {
    Offline: () => null,
    Checking: ({ failure }) => Option.getOrNull(failure),
    Live: ({ failure }) => Option.getOrNull(failure),
  });

test("away, the well draws nothing from the phase it kept", () => {
  forEveryCombination(DOMAINS, (input) => {
    expect(WellView.$is("Offline")(wellViewOf(input))).toBe(!input.connected);
  });
});

test("a failure shows exactly while the server is still in the phase it failed in", () => {
  forEveryCombination(DOMAINS, (input) => {
    expect(failureOf(wellViewOf(input)) !== null).toBe(
      input.connected && input.failure !== null && input.failure.phase === input.phase
    );
  });
});

test("the phase's buttons are pressable exactly when no other action is out, whatever a setting write does", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = wellViewOf(input);

    if (WellView.$is("Live")(view)) expect(view.canAct).toBe(!input.acting);
  });
});

test("the folder and model can be changed exactly on a live machine whose preferences arrived, with no write out", () => {
  forEveryCombination(DOMAINS, (input) => {
    expect(canConfigure(input)).toBe(input.connected && input.preferencesLoaded && !input.saving);
  });
});

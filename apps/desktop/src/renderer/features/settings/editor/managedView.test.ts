/** Tab completion's model well (12-11): the view over every input. */
import { forEveryCombination } from "@polaris/view-state/testing";
import { afterEach, expect, test } from "bun:test";
import { Option } from "effect";
import {
  canConfigure,
  lastFailure,
  type Phase,
  resetModelWell,
  runInWell,
  wellActions,
  type WellFailure,
  wellSettings,
  WellView,
  wellViewOf,
} from "./managedView.ts";

afterEach(resetModelWell);

const PHASES: ReadonlyArray<Phase | null> = [null, "Absent", "Downloading", "Serving", "Failed"];

const FAILURES: ReadonlyArray<WellFailure | null> = [
  null,
  { message: "no space left", phase: "Absent", at: 1 },
  { message: "folder unwritable", phase: "Serving", at: 2 },
  { message: "unreachable", phase: null, at: 3 },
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

test("the well is live exactly on a connected machine with a known phase, and checks before one", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = wellViewOf(input);

    expect(WellView.$is("Live")(view)).toBe(input.connected && input.phase !== null);
    expect(WellView.$is("Checking")(view)).toBe(input.connected && input.phase === null);

    if (WellView.$is("Live")(view)) expect(view.phase === input.phase).toBe(true);
  });
});

test("the phase's buttons are pressable exactly when no other action is out, whatever a setting write does", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = wellViewOf(input);
    const canAct = WellView.$is("Live")(view) && view.canAct;

    expect(canAct).toBe(input.connected && input.phase !== null && !input.acting);
  });
});

test("the folder and model can be changed exactly on a live machine whose preferences arrived, with no write out", () => {
  forEveryCombination(DOMAINS, (input) => {
    expect(canConfigure(input)).toBe(input.connected && input.preferencesLoaded && !input.saving);
  });
});

const KEY = "local\u0000client";

const fail = (store: typeof wellActions, message: string, phase: Phase) =>
  runInWell(
    store,
    KEY,
    () => phase,
    () => Promise.reject(new Error(message))
  );

test("the later failure shows, whichever slot it came from", async () => {
  await fail(wellActions, "no space left", "Absent");
  await fail(wellSettings, "folder unwritable", "Absent");

  expect(lastFailure(wellActions.get(KEY), wellSettings.get(KEY))?.message).toBe(
    "folder unwritable"
  );
});

test("starting one slot clears the other's failure", async () => {
  await fail(wellActions, "no space left", "Absent");
  await runInWell(
    wellSettings,
    KEY,
    () => "Absent",
    () => Promise.resolve()
  );

  expect(lastFailure(wellActions.get(KEY), wellSettings.get(KEY))).toBeNull();
});

test("a failure keeps the phase the server is in when it lands, not when it started", async () => {
  let phase: Phase = "Absent";
  const out = Promise.withResolvers<void>();

  const done = runInWell(
    wellActions,
    KEY,
    () => phase,
    () => out.promise
  );

  phase = "Downloading";
  out.reject(new Error("cancelled"));
  await done;

  expect(lastFailure(wellActions.get(KEY), wellSettings.get(KEY))?.phase).toBe("Downloading");
});

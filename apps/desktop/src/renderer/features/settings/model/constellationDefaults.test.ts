import { describe, expect, test } from "bun:test";
import {
  alsoSet,
  choiceOf,
  type HostDefaults,
  selectionOf,
  startsOn,
} from "./constellationDefaults.ts";

const NONE: HostDefaults = { defaults: null, backend: null, ui: null, inspector: null };

describe("a Host's selection and its chips", () => {
  test("a pick stores only what was chosen, and Automatic clears it", () => {
    expect(selectionOf({ harness: "codex", model: "m1", effort: "high" }, null)).toEqual({
      harness: "codex",
      model: "m1",
      effort: "high",
    });
    expect(selectionOf({ harness: "fx", model: null, effort: null }, null)).toEqual({
      harness: "fx",
    });
    expect(selectionOf(null, { harness: "fx" })).toBeNull();
  });

  test("fast mode and Daybreak survive a new effort, not a new model or harness", () => {
    const held = {
      harness: "codex",
      model: "m1",
      effort: "high",
      serviceTier: "priority",
      daybreak: true,
    } as const;

    expect(selectionOf({ harness: "codex", model: "m1", effort: "low" }, held)).toEqual({
      ...held,
      effort: "low",
    });
    expect(selectionOf({ harness: "codex", model: "m2", effort: "high" }, held)).toEqual({
      harness: "codex",
      model: "m2",
      effort: "high",
    });
    expect(selectionOf({ harness: "claude", model: null, effort: null }, held)).toEqual({
      harness: "claude",
    });
  });

  test("what the chips can't show is said beside them", () => {
    expect(alsoSet({ harness: "codex", model: "m1" })).toBeNull();
    expect(alsoSet({ harness: "codex", serviceTier: "priority", daybreak: true })).toBe(
      "Also set: Fast mode · Daybreak"
    );
    // A selection without a Harness shows as Automatic; its Model still applies.
    expect(choiceOf({ model: "gpt-6.2-sol", effort: "high" })).toBeNull();
    expect(alsoSet({ model: "gpt-6.2-sol", effort: "high" })).toBe("Also set: GPT-6.2-Sol · High");
  });
});

test("a kind of task starts on its own pick, then the default, then the lead's", () => {
  const defaults = { harness: "antigravity" };

  expect(startsOn({ ...NONE, defaults, backend: { harness: "fx" } }, "backend")).toBe("fx");
  expect(startsOn({ ...NONE, defaults, backend: { harness: "fx" } }, "ui")).toBe("antigravity");
  expect(startsOn(NONE, "ui")).toBeNull();
});

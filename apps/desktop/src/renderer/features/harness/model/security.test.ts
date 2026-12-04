import { describe, expect, test } from "bun:test";
import type { ModelData } from "./models.ts";
import {
  type AccessData,
  accessBadge,
  chipBadge,
  filterModels,
  grantedChoice,
  unavailableReason,
} from "./security.ts";

const model = (id: string, patch: Partial<ModelData> = {}): ModelData => ({
  id,
  name: id,
  description: null,
  efforts: [],
  defaultEffort: null,
  isDefault: false,
  security: false,
  gate: null,
  ...patch,
});

const opus = model("claude-opus-5-5", { security: true });

const mythos = model("claude-mythos-5-2", { security: true, gate: "mythos" });

const haiku = model("claude-haiku-4-5");

const daybreak = model("gpt-daybreak-blue-latest", { security: true, gate: "daybreak" });

const sol = model("gpt-6.1-sol");

const access = (daybreak: AccessData["daybreak"], cvp: AccessData["cvp"]): AccessData => ({
  daybreak,
  cvp,
});

describe("access badges", () => {
  test.each([
    ["a Claude security Model with CVP", opus, access("unknown", "granted"), "CVP: Defense Access"],
    ["Mythos with CVP", mythos, access("unknown", "granted"), "CVP: Defense Access"],
    ["a Claude security Model, CVP unknown", opus, access("unknown", "unknown"), null],
    ["a Model that isn't security-focused, CVP granted", haiku, access("unknown", "granted"), null],
    ["Daybreak Blue with Daybreak", daybreak, access("granted", "unknown"), "Daybreak access"],
    ["Daybreak Blue, Daybreak unknown", daybreak, access("unknown", "granted"), null],
    ["Daybreak Blue, Daybreak not granted", daybreak, access("notGranted", "granted"), null],
    ["another Codex Model with Daybreak", sol, access("granted", "unknown"), null],
  ])("%s", (_, m, a, badge) => {
    expect(accessBadge(m, a)).toBe(badge);
  });

  test("the chip says CVP for a CVP Model only, never for Daybreak", () => {
    expect(
      [opus, daybreak, haiku, undefined].map((m) => chipBadge(m, access("granted", "granted")))
    ).toEqual(["CVP", null, null, null]);
  });
});

describe("what can't be picked", () => {
  test("Daybreak Blue says why when the account isn't granted Daybreak", () => {
    expect(unavailableReason(daybreak, access("notGranted", "unknown"))).toBe(
      "Daybreak access isn't granted for this ChatGPT account"
    );
  });

  test.each([
    ["Daybreak unknown: the Harness decides", daybreak, access("unknown", "unknown")],
    ["Daybreak granted", daybreak, access("granted", "unknown")],
    ["another Model on an account without Daybreak", sol, access("notGranted", "unknown")],
  ])("%s", (_, m, a) => {
    expect(unavailableReason(m, a)).toBeNull();
  });
});

test("the Security filter keeps only security-focused Models, in the Harness's order", () => {
  const listed = [haiku, opus, sol, mythos, daybreak];

  expect(filterModels("security", listed).map((m) => m.id)).toEqual([
    opus.id,
    mythos.id,
    daybreak.id,
  ]);
  expect(filterModels("all", listed)).toEqual(listed);
});

describe("a saved Model the account can't run", () => {
  const codex = [{ ...sol, isDefault: true }, daybreak];
  const saved = { model: daybreak.id, effort: "high" };

  test("gives way to the Harness default, saying why", () => {
    expect(grantedChoice("codex", saved, codex, access("notGranted", "unknown"))).toEqual({
      choice: { model: sol.id, effort: null },
      note: "Daybreak access isn't granted for this ChatGPT account, so this session starts on gpt-6.1-sol.",
    });
  });

  test.each([
    ["Daybreak granted", access("granted", "unknown")],
    ["Daybreak unknown: the Harness decides", access("unknown", "unknown")],
  ])("is kept with %s", (_, a) => {
    expect(grantedChoice("codex", saved, codex, a)).toEqual({ choice: saved, note: null });
  });

  test("never falls back to a refused default", () => {
    const daybreakFirst = [{ ...daybreak, isDefault: true }, sol];

    expect(
      grantedChoice("codex", saved, daybreakFirst, access("notGranted", "unknown")).choice?.model
    ).toBe(sol.id);
  });
});

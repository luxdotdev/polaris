import { describe, expect, test } from "bun:test";
import type { ModelData } from "./models.ts";
import {
  type AccessData,
  accessBadge,
  chipBadge,
  awaitingAccess,
  filterModels,
  gateOfId,
  grantedChoice,
  type Listing,
  refusal,
  UNKNOWN_ACCESS,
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

const listing = (
  models: ReadonlyArray<ModelData>,
  a: AccessData,
  state: Listing["state"] = "answered"
): Listing => ({ models, access: a, state });

describe("the access check every Model send goes through", () => {
  test.each([
    [
      "Daybreak Blue, not granted",
      [sol, daybreak],
      daybreak.id,
      access("notGranted", "unknown"),
      "Daybreak",
    ],
    // codex/models.ts reports notGranted exactly when the catalog leaves the row out.
    [
      "Daybreak Blue missing from the catalog, not granted",
      [sol],
      daybreak.id,
      access("notGranted", "unknown"),
      "Daybreak",
    ],
    [
      "Mythos the listing didn't grant",
      [opus, haiku],
      mythos.id,
      access("unknown", "unknown"),
      "Mythos",
    ],
    [
      "Claude Code's mythos alias, not granted",
      [opus],
      "mythos",
      access("unknown", "unknown"),
      "Mythos",
    ],
    ["Daybreak Blue, granted", [sol], daybreak.id, access("granted", "unknown"), null],
    ["Daybreak Blue, unknown", [sol], daybreak.id, access("unknown", "unknown"), null],
    ["Mythos with CVP", [mythos], mythos.id, access("unknown", "granted"), null],
    ["a Model with no gate", [sol, daybreak], sol.id, access("notGranted", "unknown"), null],
    ["the Harness default", [sol], null, access("notGranted", "unknown"), null],
  ])("%s", (_, models, id, a, refused) => {
    const reason = refusal(listing(models, a), id);

    expect(reason === null ? null : reason.split(" ")[0]).toBe(refused);
  });

  test.each(["loading", "failed"] as const)(
    "a %s listing leaves Mythos to the Daemon, and only loading holds a send",
    (state) => {
      expect(refusal(listing([], access("unknown", "unknown"), state), mythos.id)).toBeNull();
      expect(awaitingAccess(listing([], UNKNOWN_ACCESS, state), daybreak.id)).toBe(
        state === "loading"
      );
      expect(awaitingAccess(listing([], UNKNOWN_ACCESS, state), sol.id)).toBe(false);
    }
  );
});

describe("a saved Model the account can't run", () => {
  const codex = [{ ...sol, isDefault: true }, daybreak];
  const saved = { model: daybreak.id, effort: "high" };

  test.each([
    ["listed", codex],
    ["missing from the catalog", [{ ...sol, isDefault: true }]],
  ])("gives way to the Harness default, saying why, when %s", (_, models) => {
    expect(grantedChoice("codex", saved, listing(models, access("notGranted", "unknown")))).toEqual(
      {
        choice: { model: sol.id, effort: null },
        note: "Daybreak access isn't granted for this ChatGPT account, so this session starts on gpt-6.1-sol.",
      }
    );
  });

  test.each([
    ["Daybreak granted", access("granted", "unknown")],
    ["Daybreak unknown: the Harness decides", access("unknown", "unknown")],
  ])("is kept with %s", (_, a) => {
    expect(grantedChoice("codex", saved, listing(codex, a))).toEqual({ choice: saved, note: null });
  });

  test("never falls back to a refused default", () => {
    const daybreakFirst = [{ ...daybreak, isDefault: true }, sol];

    expect(
      grantedChoice("codex", saved, listing(daybreakFirst, access("notGranted", "unknown"))).choice
        ?.model
    ).toBe(sol.id);
  });
});

describe("Daybreak as a session option (ADR 0147)", () => {
  const sol6 = model("gpt-6-sol", { daybreak: "available" });
  const astra = model("gpt-6.3-astra", { daybreak: "unavailable" });

  const listed = (daybreak: AccessData["daybreak"]): Listing => ({
    models: [sol6, astra],
    access: access(daybreak, "unknown"),
    state: "answered",
  });

  test.each([
    ["on a Model that takes it", "granted", sol6.id, true, null],
    ["off, on a Model that doesn't take it", "granted", astra.id, false, null],
    [
      "on a Model that doesn't take it",
      "granted",
      astra.id,
      true,
      "Daybreak isn't available on this Model. Turn Daybreak off or choose another Model.",
    ],
    [
      "on an account without it",
      "notGranted",
      sol6.id,
      true,
      "Daybreak access isn't granted for this ChatGPT account",
    ],
    ["off, on an account without it", "notGranted", sol6.id, false, null],
    [
      "on a Model that doesn't take it, on an account without it",
      "notGranted",
      astra.id,
      true,
      "Daybreak isn't available on this Model. Turn Daybreak off or choose another Model.",
    ],
  ] as const)("Daybreak %s: %p", (_, daybreak, id, on, expected) => {
    expect(refusal(listed(daybreak), id, on)).toBe(expected);
  });

  test("a Daybreak Red id is refused whatever the account has", () => {
    expect(refusal(listed("granted"), "gpt-daybreak-red-latest")).toBe(
      "Polaris doesn't run Daybreak Red. Choose gpt-6-sol with Daybreak on instead."
    );
  });

  test.each([
    ["with a provider prefix", "openai/gpt-daybreak-blue-latest"],
    ["in another case", "Daybreak-Blue"],
  ])("a retired Daybreak Blue id %s is checked as gpt-6-sol with Daybreak", (_, id) => {
    expect(refusal(listed("notGranted"), id)).toBe(
      "Daybreak access isn't granted for this ChatGPT account"
    );
    expect(gateOfId(id)).toBe("daybreak");
  });

  test("a Model that takes Daybreak is badged when granted and kept by the Security filter", () => {
    expect(accessBadge(sol6, access("granted", "unknown"))).toBe("Daybreak access");
    expect(accessBadge(sol6, access("unknown", "unknown"))).toBeNull();
    const enrolling = model("gpt-6-luna", { daybreak: "enrollmentRequired" });

    expect(filterModels("security", [astra, sol6, enrolling])).toEqual([sol6, enrolling]);
  });

  test("a send with Daybreak waits for the listing; one without it doesn't", () => {
    const loading: Listing = { models: [], access: UNKNOWN_ACCESS, state: "loading" };

    expect([awaitingAccess(loading, sol6.id, true), awaitingAccess(loading, sol6.id)]).toEqual([
      true,
      false,
    ]);
  });
});

import { MODEL_ACCESS_DENIED } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { DaybreakRow, daybreakFor, daybreakRowOf, NOT_ON_THIS_MODEL } from "./daybreak.ts";
import type { ModelData } from "./models.ts";
import type { AccessData } from "./security.ts";

const row = (daybreak: NonNullable<ModelData["daybreak"]> | null): ModelData => ({
  id: "gpt-6-sol",
  name: "GPT-6-Sol",
  description: null,
  efforts: [],
  defaultEffort: null,
  isDefault: true,
  security: false,
  gate: null,
  daybreak,
});

const DAYBREAKS = ["available", "enrollmentRequired", "unavailable", null] as const;

const ACCESS = ["granted", "notGranted", "unknown"] as const;

test("the switch is offered only on Codex, to a Daemon that takes it, on a Model that does", () => {
  forEveryCombination(
    {
      harness: ["codex", "claude"],
      capable: [true, false],
      daybreak: [...DAYBREAKS, "unlisted"],
      access: ACCESS,
      on: [true, false],
    },
    ({ harness, capable, daybreak, access, on }) => {
      const view = daybreakRowOf({
        harness,
        capable,
        model: daybreak === "unlisted" ? undefined : row(daybreak),
        access: { daybreak: access, cvp: "unknown" } satisfies AccessData,
        on,
      });

      const shown = harness === "codex" && capable && daybreak !== "unlisted" && daybreak !== null;

      expect(DaybreakRow.$is("Hidden")(view)).toBe(!shown);
      expect(DaybreakRow.$is("Offered")(view)).toBe(shown && daybreak === "available");

      if (DaybreakRow.$is("Offered")(view)) expect(view.on).toBe(on);
    }
  );
});

test.each([
  ["a Model that needs enrolment", "enrollmentRequired", "unknown", MODEL_ACCESS_DENIED.daybreak],
  ["an account without Daybreak", "unavailable", "notGranted", MODEL_ACCESS_DENIED.daybreak],
  ["a Model that doesn't take it", "unavailable", "granted", NOT_ON_THIS_MODEL],
] as const)("the switch is off on %s, and says why", (_, daybreak, access, reason) => {
  const view = daybreakRowOf({
    harness: "codex",
    capable: true,
    model: row(daybreak),
    access: { daybreak: access, cvp: "unknown" },
    on: true,
  });

  expect(view).toEqual(DaybreakRow.Refused({ reason }));
});

test("a pick carries Daybreak only onto a Model that takes it, or one the Daemon must judge", () => {
  expect(daybreakFor(row("available"), true)).toBe(true);
  expect(daybreakFor(row("unavailable"), true)).toBe(false);
  expect(daybreakFor(row(null), true)).toBe(false);
  expect(daybreakFor(undefined, true)).toBe(true);
  expect(daybreakFor(row("available"), false)).toBe(false);
});

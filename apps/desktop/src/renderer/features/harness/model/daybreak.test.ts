import { MODEL_ACCESS_DENIED } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { DaybreakRow, daybreakFor, daybreakRowOf } from "./daybreak.ts";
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

test("the switch is offered on a Model that takes Daybreak, shown off only when access is missing", () => {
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

      const reports =
        harness === "codex" && capable && daybreak !== "unlisted" && daybreak !== null;

      const denied = daybreak === "enrollmentRequired" || access === "notGranted";
      const shown = reports && (daybreak === "available" || denied);

      expect(DaybreakRow.$is("Hidden")(view)).toBe(!shown);
      expect(DaybreakRow.$is("Offered")(view)).toBe(shown && daybreak === "available");

      if (DaybreakRow.$is("Offered")(view)) expect(view.on).toBe(on);
    }
  );
});

test.each([
  ["a Model that needs enrolment", "enrollmentRequired", "unknown", MODEL_ACCESS_DENIED.daybreak],
  ["an account without Daybreak", "unavailable", "notGranted", MODEL_ACCESS_DENIED.daybreak],
] as const)("the switch is off for %s, with the Daemon's words", (_, daybreak, access, reason) => {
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

test("a Model that doesn't take Daybreak, on an account that has it, shows no switch", () => {
  expect(
    daybreakRowOf({
      harness: "codex",
      capable: true,
      model: row("unavailable"),
      access: { daybreak: "granted", cvp: "unknown" },
      on: true,
    })
  ).toEqual(DaybreakRow.Hidden());
});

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
      // A Model that doesn't take Daybreak shows nothing, whatever the account has.
      const shown = reports && daybreak !== "unavailable" && (daybreak === "available" || denied);

      expect(DaybreakRow.$is("Hidden")(view)).toBe(!shown);
      expect(DaybreakRow.$is("Offered")(view)).toBe(shown && daybreak === "available");

      if (!DaybreakRow.$is("Hidden")(view)) expect(view.on).toBe(on);
    }
  );
});

test.each([true, false])(
  "on a Model that needs enrolment the switch is refused with the Daemon's words (on: %p)",
  (on) => {
    const view = daybreakRowOf({
      harness: "codex",
      capable: true,
      model: row("enrollmentRequired"),
      access: { daybreak: "notGranted", cvp: "unknown" },
      on,
    });

    expect(view).toEqual(DaybreakRow.Refused({ reason: MODEL_ACCESS_DENIED.daybreak, on }));
  }
);

test("a Model that doesn't take Daybreak shows no row, even on an account without it", () => {
  expect(
    daybreakRowOf({
      harness: "codex",
      capable: true,
      model: row("unavailable"),
      access: { daybreak: "notGranted", cvp: "unknown" },
      on: false,
    })
  ).toEqual(DaybreakRow.Hidden());
});

test("a pick carries Daybreak only onto a Model that takes it, or one the Daemon must judge", () => {
  expect(daybreakFor(row("available"), true)).toBe(true);
  expect(daybreakFor(row("unavailable"), true)).toBe(false);
  expect(daybreakFor(row(null), true)).toBe(false);
  expect(daybreakFor(undefined, true)).toBe(true);
  expect(daybreakFor(row("available"), false)).toBe(false);
  // Losing the account's access never turns it off for the user.
  expect(daybreakFor(row("enrollmentRequired"), true)).toBe(true);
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

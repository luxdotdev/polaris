import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { availabilityCheckOf, belowCardsOf } from "./check.ts";

test("'No harness is ready' shows exactly when a report is in and has none ready (06-13)", () => {
  forEveryCombination(
    { canWatch: [false, true], reported: [false, true], noneReady: [false, true] },
    ({ canWatch, reported, noneReady }) => {
      const check = availabilityCheckOf({ canWatch, reported });
      const shown = { check: check._tag, below: belowCardsOf(check, noneReady)._tag };

      expect(shown.check === "CannotCheck").toBe(!canWatch);
      expect(shown.check === "Checking").toBe(canWatch && !reported);
      expect(shown.below === "NotReady").toBe(canWatch && reported && noneReady);
    }
  );
});

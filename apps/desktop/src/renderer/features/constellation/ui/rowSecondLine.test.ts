import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { secondLineOf, type TaskSecondLine } from "./rowSecondLine.ts";

const BUTTON_TAGS: ReadonlySet<TaskSecondLine["_tag"]> = new Set([
  "SetupFailed",
  "Stalled",
  "HandedClaim",
  "PausedClaim",
]);

describe("secondLineOf exhaustive enumeration (02-3)", () => {
  test("every combination of the 7 inputs obeys the row second-line and action invariants", () => {
    const checked = forEveryCombination(
      {
        hasLine: [false, true],
        hasBlocks: [false, true],
        setup: ["none", "running", "failed"],
        attention: ["none", "stalled", "handed", "other"],
        promoted: [false, true],
        lead: [false, true],
        actions: [false, true],
      },
      (input) => {
        const view = secondLineOf(input);
        const hasButtons = BUTTON_TAGS.has(view._tag);
        const hasContent = input.hasLine || input.hasBlocks;

        // Navigator and actionless views (Mission Control drill-in) never render row buttons.
        if (!input.lead || !input.actions) expect(hasButtons).toBe(false);

        // No empty second line: when there is neither content nor buttons, the line is None.
        if (!hasContent && !hasButtons) expect(view._tag).toBe("None");

        if (hasContent && !hasButtons) expect(view._tag).toBe("LineOnly");

        // Setup failed wins over promoted and stalled, and renders even in one-line lists.
        if (input.lead && input.actions && input.setup === "failed")
          expect(view._tag).toBe("SetupFailed");

        // A running setup never shows Claim or Stalled buttons alongside "setting up".
        if (input.setup === "running") expect(hasButtons).toBe(false);

        // Stalled shows Start even in one-line lists, unless setup takes precedence.
        if (input.lead && input.actions && input.setup === "none" && input.attention === "stalled")
          expect(view._tag).toBe("Stalled");

        // Promoted Claims show HandedClaim iff handed, else PausedClaim (when not setup/stalled).
        if (
          input.lead &&
          input.actions &&
          input.setup === "none" &&
          input.attention !== "stalled" &&
          input.promoted
        )
          expect(view._tag).toBe(input.attention === "handed" ? "HandedClaim" : "PausedClaim");
      }
    );

    expect(checked).toBe(384);
  });
});

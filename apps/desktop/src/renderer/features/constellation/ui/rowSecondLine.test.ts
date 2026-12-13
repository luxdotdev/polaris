import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { Predicate } from "effect";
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

        const lead = input.lead && input.actions;
        const setupNone = input.setup === "none";

        // Navigator and actionless views (Mission Control drill-in) never render row buttons.
        if (!lead) expect(hasButtons).toBe(false);

        // No empty second line, and content is never dropped when there are no buttons.
        if (!hasButtons) expect(view._tag).toBe(hasContent ? "LineOnly" : "None");

        // Retry shows iff setup failed and the viewer is the Lead, even in one-line lists.
        expect(Predicate.isTagged(view, "SetupFailed")).toBe(lead && input.setup === "failed");

        // Start shows iff the Task stalled with no setup on the row.
        expect(Predicate.isTagged(view, "Stalled")).toBe(
          lead && setupNone && input.attention === "stalled"
        );

        // Claim buttons show iff a promoted Claim is the row's only call to action.
        const claimButtons =
          Predicate.isTagged(view, "HandedClaim") || Predicate.isTagged(view, "PausedClaim");

        expect(claimButtons).toBe(
          lead && setupNone && input.attention !== "stalled" && input.promoted
        );

        // A handed Claim leads with Approve; a paused one doesn't.
        if (claimButtons)
          expect(Predicate.isTagged(view, "HandedClaim")).toBe(input.attention === "handed");
      }
    );

    expect(checked).toBe(384);
  });
});

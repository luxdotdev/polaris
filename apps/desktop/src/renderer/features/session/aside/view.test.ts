import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Predicate } from "effect";
import { AsideComposerView, asideViewOf } from "./view.ts";

const DOMAINS = {
  away: [null, "studio is offline"],
  capable: [false, true],
  answering: [false, true],
  asking: [false, true],
  viewing: ["open", "cleared", "gone"],
  refusal: [false, true],
} as const;

describe("the Aside tab's view, over every input in any order of arrival", () => {
  test("each composer variant shows exactly under its own inputs, with the host's reason", () => {
    forEveryCombination(DOMAINS, (input) => {
      const { composer } = asideViewOf(input);
      const here = input.away === null;
      const free = here && !input.answering;

      expect(Predicate.isTagged(composer, "Away")).toBe(!here);
      expect(Predicate.isTagged(composer, "Answering")).toBe(here && input.answering);
      expect(Predicate.isTagged(composer, "Unsupported")).toBe(free && !input.capable);
      expect(Predicate.isTagged(composer, "Asking")).toBe(free && input.capable && input.asking);
      expect(Predicate.isTagged(composer, "Ready")).toBe(free && input.capable && !input.asking);

      if (input.away !== null)
        expect(composer).toEqual(
          AsideComposerView.Away({ reason: input.away, answering: input.answering })
        );
    });
  });

  test("Clear goes only to a connected host that answers Asides, on the open Aside", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(asideViewOf(input).canClear).toBe(
        input.away === null && input.capable && input.viewing !== "cleared"
      );
    });
  });

  test("the answering dot is live only while the host streams it, held while it's away", () => {
    forEveryCombination(DOMAINS, (input) => {
      const { activity } = asideViewOf(input);

      expect(activity === "live").toBe(input.answering && input.away === null);
      expect(activity === "held").toBe(input.answering && input.away !== null);
      expect(activity === null).toBe(!input.answering);
    });
  });

  test("a refusal shows exactly under the open Aside, never a cleared one; a gone one reads as open", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = asideViewOf(input);

      expect(view.past).toBe(input.viewing === "cleared");
      expect(view.refusal).toBe(input.refusal && input.viewing !== "cleared");
    });
  });
});

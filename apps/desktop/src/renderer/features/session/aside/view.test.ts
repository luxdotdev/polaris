import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Predicate } from "effect";
import { asideViewOf } from "./view.ts";

const DOMAINS = {
  away: [null, "studio is offline"],
  capable: [false, true],
  answering: [false, true],
  asking: [false, true],
  viewing: ["open", "cleared", "gone"],
  refusal: [false, true],
} as const;

describe("the Aside tab's view, over every input in any order of arrival", () => {
  test("it asks exactly when the Host is reachable, answers Asides, and nothing answers or is asked yet", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(Predicate.isTagged(asideViewOf(input).composer, "Ready")).toBe(
        input.away === null && input.capable && !input.answering && !input.asking
      );
    });
  });

  test("an answer streaming always shows Stop: live while the Host is there, held while it's away", () => {
    forEveryCombination(DOMAINS, (input) => {
      const { composer } = asideViewOf(input);

      const stops =
        Predicate.isTagged(composer, "Answering") ||
        (Predicate.isTagged(composer, "Away") && composer.answering);

      expect(stops).toBe(input.answering);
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

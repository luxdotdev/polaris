import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { IntentView, intentViewOf, placeholderText, slotNotice } from "./intentView.ts";

const DOMAINS = {
  loaded: [false, true],
  away: [null, "Build box is offline"],
  listed: ["yes", "no", "unknown"],
  harness: [null, "claude"],
  commenter: [false, true],
  ended: [null, "The owner stopped sharing this session"],
} as const;

type Combination = { readonly [K in keyof typeof DOMAINS]: (typeof DOMAINS)[K][number] };

const viewOf = (input: Combination) =>
  intentViewOf({ ...input, host: "Build box", rawHarness: "mystery" });

test("the placeholder shows exactly while there is no session, and says why", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = viewOf(input);

    expect(placeholderText(view) !== null).toBe(!input.loaded);
    // Away and removed are told apart from loading: neither reads "Loading the session…".
    expect(IntentView.$is("Away")(view)).toBe(!input.loaded && input.away !== null);
    expect(IntentView.$is("Missing")(view)).toBe(
      !input.loaded && input.away === null && input.listed === "no"
    );
  });
});

test("the composer shows exactly for a writer of a known Harness on a live share", () => {
  forEveryCombination(DOMAINS, (input) => {
    const composer = IntentView.$is("Composer")(viewOf(input));

    expect(composer).toBe(
      input.loaded && input.harness !== null && !input.commenter && input.ended === null
    );
  });
});

test("whenever a loaded session has no composer, a notice says why unless it's a Commenter's", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = viewOf(input);

    if (!input.loaded || IntentView.$is("Composer")(view)) return;
    const silent = input.commenter && input.ended === null;

    expect(slotNotice(view) === null).toBe(silent);

    if (input.ended !== null) expect(slotNotice(view)).toBe(input.ended);
  });
});

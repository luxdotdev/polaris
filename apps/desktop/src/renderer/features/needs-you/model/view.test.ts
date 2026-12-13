import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { badgeOf, NeedsYouView, needsYouViewOf } from "./view.ts";

const DOMAINS = {
  waiting: [0, 1, 2],
  constellation: [0, 1, 2],
  also: [0, 1],
  answered: [0, 1],
  reviews: [0, 1],
};

test("07-5: the badge counts every card that waits, so it shows exactly when the popover has rows", () => {
  forEveryCombination(DOMAINS, (input) => {
    const cards = input.waiting + input.constellation + input.also;
    const view = needsYouViewOf(input);

    expect(badgeOf(view)).toBe(cards);
    expect(NeedsYouView.$is("Waiting")(view)).toBe(cards > 0);
  });
});

test("07-5: the sidebar is empty exactly when nothing waits and there is no news", () => {
  forEveryCombination(DOMAINS, (input) => {
    const something =
      input.waiting + input.constellation + input.also + input.answered + input.reviews > 0;

    expect(NeedsYouView.$is("Nothing")(needsYouViewOf(input))).toBe(!something);
  });
});

test("07-5: each heading shows exactly when the cards it heads follow others", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = needsYouViewOf(input);
    const sessions = NeedsYouView.$is("Waiting")(view) && view.sessionsHeading;
    const also = NeedsYouView.$is("Waiting")(view) && view.alsoHeading;

    expect(sessions).toBe(input.waiting > 0 && input.constellation > 0);
    expect(also).toBe(input.also > 0);
  });
});

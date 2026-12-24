import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Ready } from "./OnboardingCard.tsx";

afterEach(cleanup);

// ENG-1283 Q3-A: only a well inside a bordered card goes flat; this card has a drop shadow only.
test("the onboarding card's well keeps its hairline, since the card has no border", () => {
  render(
    <Ready host={{ name: "Vega Studio", platform: "macos", local: true }} onDone={() => {}} />
  );

  const card = screen.getByTestId("computer-use-onboarding");
  const well = card.querySelector<HTMLElement>('[data-slot="settings-well"]');

  expect(card.className).not.toMatch(/(^|\s)border(\s|$)/);
  expect(well?.className).toMatch(/(^|\s)border-hairline(\s|$)/);
  expect(well?.className).toMatch(/(^|\s)border(\s|$)/);
});

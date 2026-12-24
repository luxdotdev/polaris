import { cleanup } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { hostModel, workspaces } from "../../../../routes/fixtures.testing.ts";
import { mountMissionControl } from "../keyboard.testing.tsx";

let uninstall = () => {};

afterEach(() => {
  uninstall();
  cleanup();
});

test("Esc with a prefix chip backs out to the plain prompt; the next Esc closes the card", () => {
  const card = mountMissionControl({ hostModels: { local: hostModel(workspaces("local", 2)) } });

  uninstall = card.uninstall;
  const chip = () => card.screen.queryByTestId("mission-control-scope-chip");

  card.type("@");
  expect(chip()).not.toBeNull();

  card.press("Escape");
  expect(card.isOpen()).toBe(true);
  expect(chip()).toBeNull();

  card.press("Escape");
  expect(card.isOpen()).toBe(false);
});

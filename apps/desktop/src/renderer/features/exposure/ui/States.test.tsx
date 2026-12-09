import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { NoServices } from "./States.tsx";

afterEach(cleanup);

test("the recognised frameworks well has no hairline inside the outlined card (Q3-A)", () => {
  render(<NoServices workspace="trips" />);
  const well = screen.getByText("Recognised frameworks").closest(".bg-well");

  expect(well).not.toBeNull();
  expect(well?.className).not.toMatch(/(^|\s)(ring-1|border)(\s|$)/);
});

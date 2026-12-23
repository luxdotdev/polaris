import "../../../test/dom.testing.ts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { wellAround } from "../../../test/wells.testing.ts";
import { Readout } from "./Readout.tsx";

afterEach(cleanup);

test("the readout's well is flat inside the Risk Summary card (ENG-1316)", () => {
  render(<Readout tally={{ critical: 1, high: 0, medium: 2, low: 0 }} />);

  expect(wellAround(screen.getByText("Critical")).outlined).toBe(false);
});

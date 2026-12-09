import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { Palette } from "./flameDraw.ts";
import { type LegendStats, RangeRow } from "./RangeRow.tsx";

afterEach(cleanup);

const fill = ["rgb(1, 2, 3)"];

const PALETTE: Palette = {
  fills: { own: fill, dependency: fill, runtime: fill, idle: fill },
  selected: "",
  label: "",
  selectedLabel: "",
  mark: "",
  family: "",
  dark: false,
};

/** Self time summed over 0–12.4 s: 3.1 s own, 2.48 s dependencies, 6.2 s runtime, 0.62 s idle. */
const SETTLED: LegendStats = {
  window: { from: 0, to: 12_400 },
  durationMs: 12_400,
  times: { own: 3100, dependency: 2480, runtime: 6200, idle: 620 },
};

const shares = (window: { from: number; to: number }) => {
  render(
    <RangeRow
      window={window}
      total={12_400}
      legend={SETTLED}
      palette={PALETTE}
      mark={null}
      docked
      onShowAll={() => undefined}
    />
  );

  return screen.getAllByTestId("legend-share").map((share) => share.textContent);
};

test("the legend's shares are of the range they were summed over", () => {
  expect(shares({ from: 0, to: 12_400 })).toEqual(["25%", "20%", "50%", "5%"]);
  expect(screen.getByTestId("legend").getAttribute("aria-busy")).toBe("false");
});

test("while the shares lag a new range they read as pending, never as another range's", () => {
  expect(shares({ from: 0, to: 11_200 })).toEqual(["…", "…", "…", "…"]);
  expect(screen.getByTestId("legend").getAttribute("aria-busy")).toBe("true");
});

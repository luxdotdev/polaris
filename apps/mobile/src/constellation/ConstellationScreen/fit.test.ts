import { describe, expect, test } from "bun:test";
import { chartLayout, dotRowHeight, dotRows } from "../../starChart/layout.ts";
import { galleryConstellation, NOW } from "./fixtures.testing.ts";
import { chartFit, mediumChartBudget, SHEET_TOP, sheetChart } from "./fit.ts";
import { starChartOf } from "./stars.ts";
import { stressConstellation } from "./worstCase.testing.ts";

const lead = { sessionId: "lead", hostId: "mac" };

const WIDTH = 317;

const chartOf = (dataset: "done" | "worst") =>
  starChartOf(stressConstellation(dataset, lead, NOW).source);

test("waves that fit the budget draw every task as stars", () => {
  const chart = starChartOf(galleryConstellation("header", lead, NOW));

  expect(chartFit(chart, WIDTH, 400)).toEqual({
    compact: false,
    tasks: chart.tasks,
    hiddenBands: 0,
  });
});

test("waves taller than the budget compress to dots instead of clipping a band", () => {
  // Done: 21 tasks in five bands, whose waves stand taller than a small screen's share.
  const chart = chartOf("done");
  const waves = chartLayout(chart.tasks, chart.bands, WIDTH).height;
  const fit = chartFit(chart, WIDTH, waves - 1);

  expect(fit.compact).toBe(true);
  expect(fit.tasks).toHaveLength(chart.tasks.length);
});

test("dots past the budget show only whole bands and count the rest", () => {
  const chart = chartOf("worst");
  const rows = dotRows(chart.tasks, chart.bands);
  const fit = chartFit(chart, WIDTH, 150);
  const kept = rows.length - fit.hiddenBands;

  const height = (n: number) =>
    rows.slice(0, n).reduce((sum, row) => sum + dotRowHeight(row.tasks.length, WIDTH), 0) +
    (n - 1) * 8;

  expect(fit.hiddenBands).toBeGreaterThan(0);
  expect(height(kept)).toBeLessThanOrEqual(150);
  expect(height(kept + 1)).toBeGreaterThan(150);
  expect(new Set(fit.tasks.map((t) => t.band)).size).toBe(kept);
});

test.each([0, 1])(
  "a budget of %ppt, smaller than one band, draws no chart and leaves every band to the list",
  (budget) => {
    const chart = chartOf("worst");
    const fit = chartFit(chart, WIDTH, budget);

    expect(fit.tasks).toEqual([]);
    expect(fit.hiddenBands).toBe(dotRows(chart.tasks, chart.bands).length);
  }
);

describe("the chart at the Tasks sheet's medium detent (MR-2b)", () => {
  // A folded iPhone Duo: 874pt tall, 62pt over and 34pt under; medium is 554pt.
  const medium = 554;
  const bottomPad = 34;

  test("leaves room for the first Task row whole", () => {
    // Measured with a 252pt chart: the first Task row ended 466pt down the body.
    const budget = mediumChartBudget(874, {
      medium,
      bottomPad,
      chartHeight: 252,
      firstTaskBottom: 466,
    });

    const fit = chartFit(chartOf("worst"), WIDTH, budget);

    const drawn = dotRows(fit.tasks, chartOf("worst").bands).reduce(
      (sum, row, i) => sum + dotRowHeight(row.tasks.length, WIDTH) + (i === 0 ? 0 : 8),
      0
    );

    expect(fit.tasks.length).toBeGreaterThan(0);
    expect(SHEET_TOP + 466 - 252 + drawn + bottomPad).toBeLessThanOrEqual(medium);
  });

  test("successive layouts on a short screen settle even when a band fits only without the legend", () => {
    const chart = {
      tasks: [
        { id: "a", band: "a", label: "A1", wave: 1, state: "working" },
        { id: "b", band: "b", label: "B1", wave: 1, state: "blocked" },
      ],
      bands: [
        { id: "a", name: "tasks", letter: "A" },
        { id: "b", name: "next", letter: "B" },
      ],
    } as const;

    // 29pt left before the legend and gap. One band takes 16pt, the legend at least 26pt.
    let budget = 29;

    for (let pass = 0; pass < 4; pass++) {
      const { stars, legend } = sheetChart(chart, WIDTH, budget);
      const chartHeight = stars === null ? 0 : dotRowHeight(stars.tasks.length, WIDTH);
      const legendHeight = legend === null ? 0 : legend.compact ? 35 : 26;
      budget = mediumChartBudget(430, {
        medium: 273,
        bottomPad: 21,
        chartHeight,
        firstTaskBottom: 154 + chartHeight + legendHeight,
      });

      if (pass > 0) expect({ budget, chartHeight }).toEqual({ budget: 3, chartHeight: 0 });
    }
  });

  test("the budget holds as the chart it sizes moves the rows", () => {
    const at = (chartHeight: number) =>
      mediumChartBudget(874, {
        medium,
        bottomPad,
        chartHeight,
        firstTaskBottom: 214 + chartHeight,
      });

    expect(at(252)).toBe(at(120));
  });
});

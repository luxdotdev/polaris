/**
 * How the star chart fits the header's budget without cutting a band: waves while they fit,
 * else MX-X's dots, showing whole bands until the budget runs out; none when not one band fits.
 */
import {
  chartLayout,
  COMPRESS_PAST,
  DOTS,
  dotRowHeight,
  dotRows,
  isCompact,
} from "../../starChart/layout.ts";
import type { StarTask } from "../../starChart/types.ts";
import type { StarChartData } from "./stars.ts";

export interface ChartFit {
  readonly compact: boolean;
  /** The tasks the chart draws: every task, or the whole bands that fit. */
  readonly tasks: ReadonlyArray<StarTask>;
  /** Bands left out for the budget; the list sheet has them all. */
  readonly hiddenBands: number;
}

/** Fits `chart` into `width` × `budget` points. */
export const chartFit = (chart: StarChartData, width: number, budget: number): ChartFit => {
  const waves =
    chart.tasks.length <= COMPRESS_PAST &&
    chartLayout(chart.tasks, chart.bands, width).height <= budget;

  if (waves) return { compact: false, tasks: chart.tasks, hiddenBands: 0 };
  const rows = dotRows(chart.tasks, chart.bands);
  let used = -DOTS.rowGap;
  let kept = 0;

  for (const row of rows) {
    used += DOTS.rowGap + dotRowHeight(row.tasks.length, width);

    if (used > budget) break;
    kept += 1;
  }

  const shown = new Set(rows.slice(0, kept).flatMap((row) => row.tasks.map((t) => t.id)));

  return {
    compact: true,
    tasks: chart.tasks.filter((t) => shown.has(t.id)),
    hiddenBands: rows.length - kept,
  };
};

/** The Tasks sheet's chart and its legend, including the first layout before width is known. */
export const sheetChart = (chart: StarChartData, width: number | null, budget: number) => {
  const fit = width === null ? null : chartFit(chart, width, budget);

  return {
    stars:
      fit === null || fit.tasks.length === 0
        ? null
        : { tasks: fit.tasks, bands: chart.bands, compact: fit.compact },
    // The budget already reserves the legend and gap. Neither can change as bands come and go.
    legend:
      chart.tasks.length === 0 ? null : { tasks: chart.tasks, compact: isCompact(chart.tasks) },
  };
};

/** The sheet above its body: padding, the grabber, the header row and the gaps between them. */
export const SHEET_TOP = 8 + 9 + 10 + 32 + 10;

/** Before anything is measured: the chart's old share of the window. */
const UNMEASURED_SHARE = 0.26;

export interface MediumMeasure {
  /** The medium detent's height. */
  readonly medium: number;
  /** The sheet's padding under its body. */
  readonly bottomPad: number;
  /** The chart's drawn height, and the first Task row's bottom, in the body's coordinates. */
  readonly chartHeight: number;
  readonly firstTaskBottom: number;
}

/**
 * The chart's budget at medium (MR-2b): what's left once everything down to the first Task row
 * fits, so that row shows whole. Unmeasured, a share of the window.
 */
export const mediumChartBudget = (window: number, measured: MediumMeasure | null): number =>
  measured === null
    ? window * UNMEASURED_SHARE
    : Math.max(
        0,
        Math.floor(
          measured.medium -
            SHEET_TOP -
            measured.bottomPad -
            (measured.firstTaskBottom - measured.chartHeight)
        )
      );

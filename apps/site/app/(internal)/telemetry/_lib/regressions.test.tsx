import { describe, expect, test } from "bun:test";
import {
  generateTelemetryFixtures,
  isHourlyReport,
  type HourlyTelemetryReport,
  type TelemetryReport,
} from "@polaris/telemetry";
import { TelemetryInstallationId } from "@polaris/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { RegressionsView } from "../_components/views/regressions";
import { regressionMonitors } from "./monitor";
import { REGRESSION_METRICS } from "./regressions";
import { fixtureSources } from "./sources";
import { isRegression, regressionPct } from "./stats";
import { regressionsView } from "./views";

const base = generateTelemetryFixtures({ seed: 11, days: 5, hosts: 12 }).filter(isHourlyReport);

/** Moves every sample one bucket slower, so the mean rises well past 10%. */
const slower = (counts: ReadonlyArray<number>): ReadonlyArray<number> => [
  0,
  ...counts.slice(0, -2),
  (counts.at(-2) ?? 0) + (counts.at(-1) ?? 0),
];

/** The same Reports on Stable and, under new Installation IDs, on Nightly. */
const twoChannels = (
  nightly: (report: HourlyTelemetryReport) => HourlyTelemetryReport = (report) => report
): ReadonlyArray<TelemetryReport> =>
  base.flatMap((report) => [
    { ...report, channel: "stable" as const },
    nightly({
      ...report,
      channel: "nightly",
      installationId: TelemetryInstallationId.make(`${report.installationId.slice(0, 28)}ffff`),
    }),
  ]);

const filter = { rangeDays: 7, origin: "live" } as const;

describe("Nightly-vs-Stable regressions", () => {
  test("compares throughput drops to Stable and alerts only above ten percent", () => {
    const boundary = regressionPct(100, 90, "lower");

    expect(boundary).toBe(10);
    expect(isRegression(boundary)).toBe(false);
    expect(isRegression(regressionPct(100, 89, "lower"))).toBe(true);
    expect(regressionPct(1.1, 0.99, "lower")).toBe(10);
    expect(regressionPct(10, 11, "higher")).toBe(10);
    expect(regressionPct(10, 0, "higher")).toBe(-100);
  });

  test("identical channels show no regression", async () => {
    const view = await regressionsView(fixtureSources(twoChannels()), filter);

    expect(view.rows.filter((row) => row.regressed)).toEqual([]);
    expect(view.rows.find((row) => row.metric.name === "ttftMs")?.pct).toBeCloseTo(0, 6);
  });

  test("a slower Nightly Turn duration is flagged, and only it", async () => {
    const reports = twoChannels((report) => ({
      ...report,
      usage: report.usage.map((entry) =>
        entry.turnDurationMs === undefined
          ? entry
          : { ...entry, turnDurationMs: { counts: slower(entry.turnDurationMs.counts) } }
      ),
    }));

    const view = await regressionsView(fixtureSources(reports), filter);

    expect(view.rows.filter((row) => row.regressed).map((row) => row.metric.name)).toEqual([
      "turnDurationMs",
    ]);

    const html = renderToStaticMarkup(<RegressionsView data={view} monitors={[]} />);

    expect(html).toContain("1 regressed on Nightly: Turn duration.");
    expect(html.match(/data-regressed="true"/g)?.length).toBe(1);
  });

  test("the channel filter can't hide one side of the comparison", async () => {
    const view = await regressionsView(fixtureSources(twoChannels()), {
      ...filter,
      channel: "nightly",
    });

    expect(view.rows.find((row) => row.metric.name === "ttftMs")?.stable).not.toBeNull();
  });
});

describe("the Axiom monitors", () => {
  const monitors = regressionMonitors("telemetry-reports", ["notifier-1"]);

  test("every regression metric is checked by exactly one monitor, over live Reports only", () => {
    for (const metric of REGRESSION_METRICS) {
      const owners = monitors.filter((monitor) =>
        monitor.aplQuery.includes(`${metric.name}_pct =`)
      );

      expect(owners.length).toBe(1);
    }

    for (const monitor of monitors)
      expect(monitor.aplQuery).toContain(`column_ifexists("origin", "") == "live"`);
  });

  test("only the latency monitor expands usage entries, so budgets aren't counted once per Model", () => {
    const [latency, budgets] = monitors;

    expect(latency?.aplQuery).toContain("| mv-expand usageEntry");
    expect(latency?.aplQuery).toContain("usageEntry.ttftMs.counts[0]");
    expect(budgets?.aplQuery).not.toContain("mv-expand");
    expect(budgets?.aplQuery).toContain(
      'memoryMbCounts = column_ifexists("histograms.memoryMb.counts", dynamic([]))'
    );
    expect(budgets?.aplQuery).toContain("memoryMbCounts[0]");
  });

  test("ends with only the computed percentages as threshold inputs", () => {
    for (const monitor of monitors) {
      const outputs = monitor.aplQuery.split("\n").at(-1);

      expect(outputs).toStartWith("| summarize ");
      expect(outputs).not.toContain("_stable_n");
    }

    expect(monitors[0]?.aplQuery).toContain(
      "(todouble(tokensPerSec_nightly_w) / tokensPerSec_nightly_n)) * 100.0 / (todouble(tokensPerSec_stable_w) / tokensPerSec_stable_n)"
    );
  });

  test("alert above 10% on two runs in a row, hourly over a day, with the notifiers given", () => {
    for (const monitor of monitors) {
      expect(monitor).toMatchObject({
        type: "Threshold",
        operator: "Above",
        threshold: 10,
        intervalMinutes: 60,
        rangeMinutes: 1440,
        triggerAfterNPositiveResults: 2,
        triggerFromNRuns: 2,
        notifierIds: ["notifier-1"],
      });
    }
  });
});

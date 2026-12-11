/**
 * The Axiom monitors for a >10% Nightly regression, as code (ENG-1389). `apps/site/scripts/telemetry-monitors.ts` upserts
 * them through Axiom's `/v2/monitors`; the Regressions page shows the same APL and threshold.
 */
import {
  aplColumn,
  datasetRef,
  expandUsage,
  hourlyReports,
  reportHistogram,
} from "@polaris/telemetry/query";
import { REGRESSION_THRESHOLD_PCT } from "./stats";
import {
  channelMeanTerms,
  REGRESSION_METRICS,
  regressionPctExpression,
  type RegressionMetric,
} from "./regressions";

/** The body of Axiom's `POST /v2/monitors` (its `Monitor` schema), for a Threshold monitor. */
export interface AxiomMonitor {
  readonly name: string;
  readonly description: string;
  readonly type: "Threshold";
  readonly aplQuery: string;
  readonly operator: "Above";
  readonly threshold: number;
  readonly intervalMinutes: number;
  readonly rangeMinutes: number;
  readonly secondDelay: number;
  readonly triggerAfterNPositiveResults: number;
  readonly triggerFromNRuns: number;
  readonly alertOnNoData: boolean;
  readonly notifyByGroup: boolean;
  readonly notifierIds: ReadonlyArray<string>;
}

/** One row of `<metric>_pct` columns over the last day of live Reports; any above 10 alerts. */
export const regressionApl = (dataset: string, scope: RegressionMetric["scope"]): string => {
  const metrics = REGRESSION_METRICS.filter((metric) => metric.scope === scope);

  const terms = metrics.flatMap((metric) => [
    ...channelMeanTerms(metric, "stable"),
    ...channelMeanTerms(metric, "nightly"),
  ]);

  return [
    datasetRef(dataset),
    hourlyReports,
    `| where ${aplColumn("origin")} == "live"`,
    ...(scope === "usage" ? [expandUsage] : metrics.map(({ name }) => reportHistogram(name))),
    `| summarize ${terms.join(", ")}`,
    `| extend ${metrics.map(regressionPctExpression).join(", ")}`,
    `| summarize ${metrics.map(({ name }) => `${name}_pct = max(${name}_pct)`).join(", ")}`,
  ].join("\n");
};

const SCOPES: ReadonlyArray<{ scope: RegressionMetric["scope"]; title: string }> = [
  { scope: "usage", title: "Turn latency" },
  { scope: "report", title: "Desktop and Daemon budgets" },
];

/**
 * Hourly checks over a day of Reports, an hour late so Reports sent at the end of their hour land
 * first. Two consecutive runs must agree before it alerts.
 */
export const regressionMonitors = (
  dataset: string,
  notifierIds: ReadonlyArray<string>
): ReadonlyArray<AxiomMonitor> =>
  SCOPES.map(({ scope, title }) => ({
    name: `Polaris telemetry: Nightly ${title.toLowerCase()} regression`,
    description: `${title}: a Nightly mean more than ${REGRESSION_THRESHOLD_PCT}% worse than Stable over the last 24 hours of live Reports (ENG-1389). Defined in apps/site/app/(internal)/telemetry/_lib/monitor.ts.`,
    type: "Threshold",
    aplQuery: regressionApl(dataset, scope),
    operator: "Above",
    threshold: REGRESSION_THRESHOLD_PCT,
    intervalMinutes: 60,
    rangeMinutes: 24 * 60,
    secondDelay: 60 * 60,
    triggerAfterNPositiveResults: 2,
    triggerFromNRuns: 2,
    alertOnNoData: false,
    notifyByGroup: false,
    notifierIds,
  }));

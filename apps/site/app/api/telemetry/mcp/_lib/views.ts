/** Each dashboard view as a report: the pages' own view functions, in rows an agent can read. */
import type { TelemetryQueryFilter } from "@polaris/telemetry/query";
import { Match } from "effect";
import {
  fmtDelta,
  fmtInt,
  fmtShare,
  fmtUnit,
} from "../../../../(internal)/telemetry/_components/format";
import {
  channelName,
  harnessName,
  MILESTONE_LABELS,
  performanceClassName,
} from "../../../../(internal)/telemetry/_components/labels";
import {
  CRASH_CHANNELS,
  crashAvailability,
  crashRateDefinition,
  crashRatesByChannel,
} from "../../../../(internal)/telemetry/_lib/crashes";
import type { Sources } from "../../../../(internal)/telemetry/_lib/sources";
import { REGRESSION_THRESHOLD_PCT } from "../../../../(internal)/telemetry/_lib/stats";
import {
  adoptionView,
  BUDGET_KEYS,
  budgetsView,
  crashesView,
  DESKTOP_BUDGETS,
  funnelView,
  latencyView,
  regressionsView,
  customShareWarning,
  shareView,
  type BudgetRow,
} from "../../../../(internal)/telemetry/_lib/views";
import type { By, QueryInput } from "./input";
import type { Column, Report, Section } from "./report";

type Answer = Omit<Report, "scope">;

const ms = (value: number) => fmtUnit(value, "ms");

const tokensPerSec = (value: number) => fmtUnit(value, "tok/s");

const rate = (value: number) => value.toFixed(1);

const int = (key: string, label: string): Column => ({ key, label, format: fmtInt });

const bucketName = (by: By, bucket: string): string => {
  switch (by) {
    case "harness":
      return harnessName(bucket);
    case "performanceClass":
      return performanceClassName(bucket);
    case "channel":
      return channelName(bucket);
    case "model":
    case "day":
      return bucket;
  }
};

const NOTHING = "No Telemetry Reports match these filters.";

const latency = async (sources: Sources, filter: TelemetryQueryFilter, by: By): Promise<Answer> => {
  const dimension = by === "day" ? "model" : by;
  const rows = await latencyView(sources, filter, dimension);
  const turns = rows.reduce((sum, row) => sum + row.turns, 0);

  return {
    answer: rows.length === 0 ? NOTHING : `Latency by ${dimension} over ${fmtInt(turns)} Turns.`,
    sections: [
      {
        title: `Latency by ${dimension}`,
        columns: [
          { key: dimension, label: dimension },
          int("turns", "Turns"),
          int("installations", "Installations"),
          { key: "ttftP50Ms", label: "Time to first token p50", format: ms },
          { key: "ttftP95Ms", label: "p95", format: ms },
          { key: "tokensPerSecP50", label: "Tokens per second p50", format: tokensPerSec },
          { key: "tokensPerSecP95", label: "p95", format: tokensPerSec },
          { key: "turnP50Ms", label: "Turn duration p50", format: ms },
          { key: "turnP95Ms", label: "p95", format: ms },
        ],
        rows: rows.map((row) => ({
          [dimension]: bucketName(dimension, row.bucket),
          turns: row.turns,
          installations: row.activeHosts,
          ttftP50Ms: row.ttftMs.p50,
          ttftP95Ms: row.ttftMs.p95,
          tokensPerSecP50: row.tokensPerSec.p50,
          tokensPerSecP95: row.tokensPerSec.p95,
          turnP50Ms: row.turnDurationMs.p50,
          turnP95Ms: row.turnDurationMs.p95,
        })),
        empty: NOTHING,
      },
    ],
  };
};

const budgetCells = (row: BudgetRow) => ({
  reports: row.reports,
  installations: row.activeHosts,
  ...Object.fromEntries(
    BUDGET_KEYS.flatMap((key) => [
      [`${key}P50`, row.p50[key]],
      [`${key}P95`, row.p95[key]],
    ])
  ),
  droppedFramesPerReport: row.droppedFramesPerReport,
});

const budgets = async (sources: Sources, filter: TelemetryQueryFilter, by: By): Promise<Answer> => {
  const data = await budgetsView(sources, filter);
  const rows = by === "day" ? data.byDay : data.byClass;

  const over = BUDGET_KEYS.filter((key) => (data.total.p95[key] ?? 0) > DESKTOP_BUDGETS[key].limit);

  const limits = BUDGET_KEYS.map(
    (key) =>
      `${DESKTOP_BUDGETS[key].label} ${fmtUnit(DESKTOP_BUDGETS[key].limit, DESKTOP_BUDGETS[key].unit)}`
  ).join(", ");

  const answer =
    over.length === 0
      ? "The Desktop App is within every budget it has data for, at p95."
      : `Over budget at p95: ${over.map((key) => `${DESKTOP_BUDGETS[key].label} ${fmtUnit(data.total.p95[key], DESKTOP_BUDGETS[key].unit)}`).join(", ")}.`;

  return {
    answer: data.total.reports === 0 ? NOTHING : answer,
    sections: [
      {
        title: `Desktop App budgets, all Reports then by ${by}`,
        note: `Limits: ${limits}.`,
        columns: [
          { key: by, label: by },
          int("reports", "Reports"),
          int("installations", "Installations"),
          ...BUDGET_KEYS.flatMap((key) => {
            const { label, unit } = DESKTOP_BUDGETS[key];
            const format = (value: number) => fmtUnit(value, unit);

            return [
              { key: `${key}P50`, label: `${label} p50`, format },
              { key: `${key}P95`, label: "p95", format },
            ];
          }),
          { key: "droppedFramesPerReport", label: "Dropped frames per active hour", format: rate },
        ],
        rows:
          data.total.reports === 0
            ? []
            : [
                { [by]: "All", ...budgetCells(data.total) },
                ...rows.map((row) => ({ [by]: bucketName(by, row.bucket), ...budgetCells(row) })),
              ],
        empty: NOTHING,
      },
    ],
  };
};

const withWarning = (answer: string, warning: string | null) =>
  warning === null ? answer : `${answer} ${warning}`;

const tokens = async (
  sources: Sources,
  filter: TelemetryQueryFilter,
  by: By,
  input: QueryInput
): Promise<Answer> => {
  const measure = input.measure ?? "outputTokens";
  const unit = measure === "turns" ? "Turns" : "output tokens";
  const data = await shareView(sources, filter, measure, input.sessionStart ?? null);
  const [top] = data.series;
  const warning = customShareWarning(data, unit);

  const byModel: Section = {
    title: `${unit} by Model`,
    note: "The top 8 Models; the rest are Other.",
    columns: [
      { key: "model", label: "Model" },
      { key: "harness", label: "Harness" },
      int("total", unit),
      { key: "share", label: "Share", format: fmtShare },
    ],
    rows: data.series.map(({ model, harness, total, share }) => ({
      model,
      harness: model === "Other" ? null : harnessName(harness),
      total,
      share,
    })),
    empty: NOTHING,
  };

  const byDay: Section = {
    title: `${unit} by day and Model`,
    note: "UTC days. The top 8 Models; the rest are Other.",
    columns: [{ key: "day", label: "Day" }, ...data.series.map(({ model }) => int(model, model))],
    rows: data.days.map((day, i) => ({
      day,
      ...Object.fromEntries(data.series.map(({ model, values }) => [model, values[i] ?? 0])),
    })),
    empty: NOTHING,
  };

  return {
    answer:
      top === undefined
        ? NOTHING
        : withWarning(
            `${fmtInt(data.total)} ${unit}; ${top.model} leads with ${fmtShare(top.share)}.`,
            warning
          ),
    sections: [
      by === "day" ? byDay : byModel,
      {
        title: `${unit} by how the session started`,
        note: "Across every way of starting, whatever sessionStart is.",
        columns: [{ key: "sessionStart", label: "Started" }, int("total", unit)],
        rows: data.bySessionStart
          .filter(({ total }) => total > 0)
          .map(({ kind, total }) => ({ sessionStart: kind, total })),
        empty: NOTHING,
      },
    ],
  };
};

const adoption = async (sources: Sources, filter: TelemetryQueryFilter): Promise<Answer> => {
  const data = await adoptionView(sources, filter);
  const used = data.rows.filter((row) => row.activeHosts > 0);
  const reported = data.activeHosts > 0;

  return {
    answer: reported
      ? `${used.length} of ${data.rows.length} features were used, across ${fmtInt(data.activeHosts)} installations.`
      : NOTHING,
    sections: [
      {
        title: "Feature adoption",
        columns: [
          { key: "feature", label: "Feature" },
          int("installations", "Installations"),
          { key: "share", label: "Share", format: fmtShare },
          int("uses", "Uses"),
        ],
        rows: reported
          ? data.rows.map((row) => ({
              feature: row.feature,
              installations: row.activeHosts,
              share: row.share,
              uses: row.totalCount,
            }))
          : [],
        empty: NOTHING,
      },
    ],
  };
};

const onboarding = async (sources: Sources, filter: TelemetryQueryFilter): Promise<Answer> => {
  const steps = await funnelView(sources, filter);
  const none = steps.every((step) => step.hosts === 0);
  const installs = steps[0]?.hosts ?? 0;
  const last = steps.at(-1);

  return {
    answer:
      none || last === undefined
        ? "No installs match these filters."
        : `${fmtInt(installs)} installed; ${fmtInt(last.hosts)} reached "${MILESTONE_LABELS[last.milestone]}".`,
    sections: [
      {
        title: "Onboarding steps",
        note: "Installations set up before they began reporting count only in the later steps, so a step can be larger than the one before; it then has no share.",
        columns: [
          { key: "step", label: "Step" },
          int("installations", "Installations"),
          { key: "fromPrevious", label: "Of the step before", format: fmtShare },
          { key: "fromStart", label: "Of installs", format: fmtShare },
        ],
        rows: none
          ? []
          : steps.map((step) => ({
              step: MILESTONE_LABELS[step.milestone],
              installations: step.hosts,
              fromPrevious: step.fromPrevious,
              fromStart: step.fromStart,
            })),
        empty: "No installs match these filters.",
      },
    ],
  };
};

const tagColumns = (by: string, count: string): ReadonlyArray<Column> => [
  { key: by, label: by },
  { key: "tag", label: "Tag" },
  int("count", count),
  int("installations", "Installations affected"),
];

const crashes = async (sources: Sources, filter: TelemetryQueryFilter, by: By): Promise<Answer> => {
  const { crashData, errors } = await crashesView(sources, filter);
  const unavailable = crashAvailability(crashData.status);
  const totals = crashRatesByChannel(crashData);
  const reports = totals.stable.reports + totals.nightly.reports;
  const rows = by === "day" ? crashData.byDay : crashData.byChannel;
  const empty = unavailable ?? "No crash reports match these filters.";

  return {
    answer:
      unavailable ??
      (reports === 0
        ? "No crash reports match these filters."
        : `${fmtInt(reports)} crash reports in the last ${crashData.rangeDays} days.`),
    sections: [
      {
        title: "Crashes per 100 installations",
        note: crashRateDefinition(crashData.rangeDays),
        columns: [
          { key: "channel", label: "Channel" },
          int("reports", "Crash reports"),
          int("installations", "Installations reporting"),
          { key: "rate", label: "Rate", format: rate },
        ],
        rows: CRASH_CHANNELS.filter(
          (channel) => totals[channel].installations > 0 || totals[channel].reports > 0
        ).map((channel) => ({ channel: channelName(channel), ...totals[channel] })),
        empty: unavailable ?? "No installations reported.",
      },
      {
        title: `Crash reports by ${by} and tag`,
        columns: tagColumns(by, "Crash reports"),
        rows: rows.map((row) => ({
          [by]: bucketName(by, row.bucket),
          tag: row.tag,
          count: row.totalCount,
          installations: row.affectedHosts,
        })),
        empty,
      },
      {
        title: "Hourly error tags by channel",
        note: "Counted in hourly Reports, apart from crash reports. A crash can be in both.",
        columns: tagColumns("channel", "Errors"),
        rows: errors.map((row) => ({
          channel: channelName(row.bucket),
          tag: row.tag,
          count: row.totalCount,
          installations: row.affectedHosts,
        })),
        empty: "No hourly errors match these filters.",
      },
    ],
  };
};

export const queryAnswer = (
  sources: Sources,
  filter: TelemetryQueryFilter,
  by: By,
  input: QueryInput
): Promise<Answer> =>
  Match.value(input.view).pipe(
    Match.when("latency", () => latency(sources, filter, by)),
    Match.when("budgets", () => budgets(sources, filter, by)),
    Match.when("tokens", () => tokens(sources, filter, by, input)),
    Match.when("adoption", () => adoption(sources, filter)),
    Match.when("onboarding", () => onboarding(sources, filter)),
    Match.when("crashes", () => crashes(sources, filter, by)),
    Match.exhaustive
  );

export const overviewAnswer = async (
  sources: Sources,
  filter: TelemetryQueryFilter
): Promise<Answer> => {
  const [data, hosts, share] = await Promise.all([
    regressionsView(sources, filter),
    sources.internal.reportingHostsBy(filter, "channel"),
    shareView(sources, filter, "outputTokens"),
  ]);

  const regressed = data.rows.filter((row) => row.regressed);
  const compared = data.rows.filter((row) => row.pct !== null);
  const unavailable = crashAvailability(data.crashStatus);

  const comparison = () => {
    if (hosts.length === 0) return NOTHING;

    if (compared.length === 0) return "Nightly and Stable can't be compared: one has no data here.";

    return regressed.length === 0
      ? `None of the ${compared.length} metrics with data regressed on Nightly.`
      : `${regressed.length} of ${compared.length} metrics regressed on Nightly: ${regressed.map((row) => `${row.metric.label} (${fmtDelta(row.pct)})`).join(", ")}.`;
  };

  return {
    answer: withWarning(comparison(), customShareWarning(share, "output tokens")),
    sections: [
      {
        title: "Installations reporting",
        columns: [{ key: "channel", label: "Channel" }, int("installations", "Installations")],
        rows: hosts.map((row) => ({
          channel: channelName(row.bucket),
          installations: row.activeHosts,
        })),
        empty: NOTHING,
      },
      {
        title: "Nightly against Stable",
        note: `Means compared; "Worse by" is how much worse Nightly is (negative is better), and over ${REGRESSION_THRESHOLD_PCT}% is a regression. With few installations, treat it as a hint.`,
        columns: [
          { key: "metric", label: "Metric" },
          { key: "stable", label: "Stable mean" },
          { key: "nightly", label: "Nightly mean" },
          { key: "worseByPct", label: "Worse by", format: fmtDelta },
          { key: "verdict", label: "Verdict" },
        ],
        rows: compared.map((row) => ({
          metric: row.metric.label,
          stable: fmtUnit(row.stable, row.metric.unit),
          nightly: fmtUnit(row.nightly, row.metric.unit),
          worseByPct: row.pct,
          verdict: row.regressed ? "regressed" : "ok",
        })),
        empty: "No metric has data on both channels.",
      },
      {
        title: "Crashes per 100 installations",
        note: crashRateDefinition(data.crashRange),
        columns: [
          { key: "stable", label: "Stable", format: rate },
          { key: "nightly", label: "Nightly", format: rate },
        ],
        rows:
          unavailable !== null ||
          (data.crashRate.stable === null && data.crashRate.nightly === null)
            ? []
            : [{ stable: data.crashRate.stable, nightly: data.crashRate.nightly }],
        empty: unavailable ?? "No installations reported.",
      },
    ],
  };
};

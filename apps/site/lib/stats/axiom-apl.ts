import {
  datasetRef,
  HISTOGRAM_SPECS,
  quoteAplString as quote,
  TELEMETRY_HARNESSES,
  TELEMETRY_MODELS,
} from "@polaris/telemetry";
import { aplColumn, expandUsage, hourlyReports, reportDay } from "@polaris/telemetry/query";
import { PUBLIC_FLOOR } from "./floor";
import { labOf, LABS } from "./labs";
import { modelKey, OTHER } from "./names";
import { type DayWindow, shiftDay } from "./records";
import { RANGES, type StatsOptions, type StatsOrigin } from "./types";

export const ROW_LIMIT = 50_000;

const statement = (name: string, lines: ReadonlyArray<string>): string =>
  `let ${name} = ${lines.join("\n")};`;

const daemons = `${aplColumn("processKind")} == "daemon"`;

const daemonsOf = (origin: StatsOrigin) =>
  origin === "both" ? daemons : `${daemons} and ${aplColumn("origin")} == ${quote(origin)}`;

const timeOf = ({ first, last }: DayWindow) =>
  `_time >= datetime(${first}T00:00:00Z) and _time < datetime(${shiftDay(last, 1)}T00:00:00Z)`;

// The join stays in Axiom. Neither installation IDs nor receipt histories are result columns.
const eligibility = (dataset: string) =>
  statement("Eligible", [
    datasetRef(dataset),
    `| where ${daemonsOf("live")}`,
    `| extend registeredDay = todatetime(${aplColumn("registrationDay")}), receiptDay = tostring(${aplColumn("receivedDay")})`,
    `| where isnotnull(registeredDay) and todatetime(receiptDay) >= registeredDay`,
    // Axiom's max produces a number; aggregate UTC day offsets, not datetime values.
    `| summarize receipts = make_set(receiptDay), registered = max(datetime_diff("day", registeredDay, datetime(1970-01-01))) by host = tostring(${aplColumn("installationId")})`,
    `| where array_length(receipts) >= 3`,
    `| extend sorted = array_sort_asc(receipts)`,
    `| project host, ageDay = datetime_add("day", toint(registered) + 7, datetime(1970-01-01)), thirdDay = todatetime(sorted[2])`,
  ]);

const reportEligibility = (floor: number): ReadonlyArray<string> =>
  floor === 0
    ? ["| extend eligible = true"]
    : [
        `| join kind=leftouter (Eligible) on host`,
        `| extend eligible = isnotnull(thirdDay) and todatetime(day) >= ageDay and todatetime(day) >= thirdDay`,
      ];

const reports = (dataset: string, window: DayWindow, { floor, origin }: StatsOptions) => [
  ...(floor === 0 ? [] : [eligibility(dataset)]),
  statement("ReportRows", [
    datasetRef(dataset),
    `| where ${daemonsOf(origin)} and ${timeOf(window)}`,
    `| extend day = ${reportDay}, host = tostring(${aplColumn("installationId")})`,
  ]),
  statement("Reports", ["ReportRows", ...reportEligibility(floor)]),
];

const modelVariants = TELEMETRY_MODELS.filter((model) => modelKey(model) !== model);

const modelLabel = `case(${modelVariants.map((model) => `rawModel == ${quote(model)}, ${quote(modelKey(model))}`).join(", ")}, rawModel)`;

const labLabel = `case(${LABS.map((lab) => {
  const models = TELEMETRY_MODELS.filter((model) => labOf(model) === lab);

  return `rawModel in (${models.map(quote).join(", ")}), ${quote(lab)}`;
}).join(", ")}, ${quote(OTHER)})`;

const usage = statement("Usage", [
  "Reports",
  hourlyReports,
  expandUsage,
  `| extend rawModel = tostring(usageEntry.model), harness = tostring(usageEntry.harness), sessionStart = tostring(usageEntry.sessionStart)`,
  `| where isnotempty(rawModel)`,
  `| extend model = ${modelLabel}, lab = ${labLabel}`,
]);

const TOKENS = [
  "turns",
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
] as const;

const HISTOGRAMS = ["tokensPerSec", "ttftMs"] as const;

const histTerms = (name: (typeof HISTOGRAMS)[number]) =>
  Array.from(
    { length: HISTOGRAM_SPECS[name].bounds.length + 1 },
    (_, i) => `sum(tolong(usageEntry.${name}.counts[${i}]))`
  );

const terms = [
  ...TOKENS.map((name) => `${name} = sum(tolong(usageEntry.${name}))`),
  ...HISTOGRAMS.flatMap((name) => histTerms(name).map((term, i) => `${name}${i} = ${term}`)),
];

const histColumns = HISTOGRAMS.map(
  (name) =>
    `${name} = pack_array(${histTerms(name)
      .map((_, i) => `${name}${i}`)
      .join(", ")})`
);

export const usageApl = (dataset: string, window: DayWindow, options: StatsOptions): string =>
  [
    ...reports(dataset, window, options),
    usage,
    "Usage",
    `| summarize ${terms.join(", ")} by day, rawModel, harness, sessionStart, eligible`,
    `| project day, model = rawModel, harness, sessionStart, eligible, ${[...TOKENS, ...histColumns].join(", ")}`,
    `| limit ${ROW_LIMIT}`,
  ].join("\n");

const constellation = 'sessionStart in ("constellation-worker", "loop-sweep")';

const support = statement("Support", [
  "Usage",
  "| where eligible",
  `| extend labels = pack_array(pack_array("model", model, ""), pack_array("lab", lab, ""), pack_array("harness", harness, ""), pack_array("pair", model, harness), pack_array(iff(sessionStart == "interactive", "interactive", iff(${constellation}, "constellations", "")), model, ""))`,
  "| mv-expand labels",
  "| extend metric = tostring(labels[0]), label = tostring(labels[1]), secondary = tostring(labels[2])",
  "| where isnotempty(metric)",
  "| summarize by day, host, metric, label, secondary",
  "| summarize hosts = count() by day, metric, label, secondary",
]);

// Summing first gives each Host one winner even when its usage spans several Reports or starters.
const winners = (dimension: "model" | "harness", kind: "preference" | "harnessMix"): string => {
  const labels = [
    ...new Set(dimension === "model" ? TELEMETRY_MODELS.map(modelKey) : TELEMETRY_HARNESSES),
  ].sort();

  const rank = `array_index_of(dynamic(${JSON.stringify(labels)}), label)`;

  return [
    "Usage",
    `| summarize tokens = sum(tolong(usageEntry.outputTokens)) by day, host, label = iff(eligible, ${dimension}, ${quote(OTHER)})`,
    `| extend score = tokens * ${labels.length + 1} - ${rank}`,
    "| summarize arg_max(score, label) by day, host",
    "| summarize hosts = count() by day, label",
    `| extend metric = ${quote(kind)}, secondary = ""`,
  ].join("\n");
};

const activeUsage = [
  "Usage",
  "| summarize by day, host",
  "| summarize hosts = count() by day",
  '| extend metric = "active", label = "", secondary = ""',
].join("\n");

const harnessReach = (floor: number) =>
  [
    "Usage",
    `| extend label = iff(eligible, harness, ${quote(OTHER)})`,
    "| summarize by day, host, label",
    `| join kind=leftouter (Support | where metric == "harness" | project day, label, supported = hosts) on day, label`,
    `| extend label = iff(coalesce(supported, 0) >= ${floor}, label, ${quote(OTHER)})`,
    "| summarize by day, host, label",
    "| summarize hosts = count() by day, label",
    '| extend metric = "harnessReach", secondary = ""',
  ].join("\n");

const environmentMix = (floor: number) =>
  [
    "ReportRows",
    `| extend os = tostring(${aplColumn("environment.os")}), class = tostring(${aplColumn("environment.performanceClass")})`,
    // Axiom's arg_max rejects constant columns. Eligibility is the same for every Report that day.
    "| summarize arg_max(_time, os, class) by day, host",
    ...reportEligibility(floor),
    `| extend labels = pack_array(pack_array("os", iff(eligible, os, ${quote(OTHER)})), pack_array("performanceClass", iff(eligible, class, ${quote(OTHER)})))`,
    "| mv-expand labels",
    "| summarize hosts = count() by day, metric = tostring(labels[0]), label = tostring(labels[1])",
    '| extend secondary = ""',
  ].join("\n");

export const countsApl = (dataset: string, window: DayWindow, options: StatsOptions): string =>
  [
    ...reports(dataset, window, options),
    usage,
    support,
    `Support | union (${activeUsage}), (${winners("model", "preference")}), (${winners("harness", "harnessMix")}), (${harnessReach(options.floor)}), (${environmentMix(options.floor)})`,
    "| project day, metric, label, secondary, hosts",
    `| limit ${ROW_LIMIT}`,
  ].join("\n");

/** Keep range headline counts distinct over the whole range, not the sum of daily counts. */
export const rangeHostsApl = (
  dataset: string,
  window: DayWindow,
  options: StatsOptions
): string => {
  const end = shiftDay(window.last, 1);

  const labels = RANGES.flatMap((range) => {
    const mid = shiftDay(end, -range);
    const start = shiftDay(mid, -range);

    return [
      `iff(day >= ${quote(mid)}, "${range}", "")`,
      `iff(day >= ${quote(start)} and day < ${quote(mid)}, "prev${range}", "")`,
    ];
  });

  return [
    ...reports(dataset, window, options),
    "Reports",
    "| where eligible",
    `| extend periods = pack_array(${labels.join(", ")})`,
    "| mv-expand periods",
    `| extend label = tostring(periods)`,
    "| where isnotempty(label)",
    "| summarize by label, host",
    "| summarize hosts = count() by label",
  ].join("\n");
};

export const gateApl = (dataset: string, day: string, origin: StatsOrigin): string =>
  [
    ...reports(dataset, { first: day, last: day }, { floor: PUBLIC_FLOOR, origin }),
    "Reports",
    "| where eligible",
    "| summarize by host",
    "| summarize hosts = count()",
  ].join("\n");

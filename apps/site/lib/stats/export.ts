/** The /stats downloads: one range as JSON or long-format CSV, under CC BY 4.0 (ENG-1390). */
import { OTHER } from "./names";
import { RANGES, type Range, type RangeStats, SCOPES, type StatsSnapshot } from "./types";

export const LICENSE = {
  name: "CC BY 4.0",
  url: "https://creativecommons.org/licenses/by/4.0/",
  attribution: "Polaris usage statistics, https://polaris.lux.dev/stats",
} as const;

export type ExportFormat = "json" | "csv";

export const exportFileName = (range: Range, format: ExportFormat) =>
  `polaris-stats-${range}d.${format}`;

/** Every download, for static generation. */
export const EXPORT_FILES = RANGES.flatMap((range) =>
  (["json", "csv"] as const).map((format) => ({
    range,
    format,
    file: exportFileName(range, format),
  }))
);

export const findExport = (file: string) => EXPORT_FILES.find((entry) => entry.file === file);

const modelLabels = (stats: RangeStats, models: StatsSnapshot["models"]) => {
  const groups = new Set([
    ...SCOPES.flatMap((scope) => stats.modelShare[scope].map((row) => row.group)),
    ...stats.reach.map((row) => row.group),
    ...stats.preference.map((row) => row.group),
    ...stats.speed.map((row) => row.group),
    ...stats.harnesses.flatMap((row) => (row.topModel === null ? [] : [row.topModel])),
  ]);

  groups.delete(OTHER);

  return Object.fromEntries(Object.entries(models).filter(([group]) => groups.has(group)));
};

export const toJson = (snapshot: StatsSnapshot, range: Range): string => {
  const stats = snapshot.ranges[`${range}`];

  return JSON.stringify(
    {
      available: true,
      license: LICENSE,
      sample: snapshot.sample,
      through: snapshot.through,
      generatedAt: snapshot.generatedAt,
      floorHosts: snapshot.floor,
      pricesFetchedAt: snapshot.pricesFetchedAt,
      models: modelLabels(stats, snapshot.models),
      ...stats,
    },
    null,
    2
  );
};

/** Shown, and sent in every download, until /stats has figures to publish. */
export const UNAVAILABLE_MESSAGE = "Stats appear once enough Hosts report. Check back soon.";

/** A download while the public gate is closed: no figures, just why. */
export const unavailableJson = (): string =>
  JSON.stringify({ available: false, license: LICENSE, message: UNAVAILABLE_MESSAGE }, null, 2);

export const unavailableCsv = (): string =>
  `${[
    `# ${LICENSE.attribution}. Licensed ${LICENSE.name}: ${LICENSE.url}`,
    `# available: false. ${UNAVAILABLE_MESSAGE}`,
    "table,day,group,metric,value",
  ].join("\n")}\n`;

type Cell = string | number | null;

const cell = (value: Cell): string => {
  if (value === null) return "";
  const text = String(value);

  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const shareRows = (table: string, rows: RangeStats["labShare"]): Array<Array<Cell>> =>
  rows.flatMap((row) => [
    [table, row.day, row.group, "output_tokens", row.outputTokens],
    [table, row.day, row.group, "turns", row.turns],
    [table, row.day, row.group, "est_spend_usd", Number(row.spendUsd.toFixed(2))],
  ]);

const headlineRows = (h: RangeStats["headline"]): ReadonlyArray<readonly [string, Cell]> => [
  ["output_tokens", h.outputTokens],
  ["turns", h.turns],
  ["active_hosts", h.activeHosts],
  ["median_tokens_per_sec", h.medianTokensPerSec],
  ["median_first_token_ms", h.medianTtftMs],
  ["constellation_turn_share", h.constellationTurnShare],
  ["previous_output_tokens", h.previous.outputTokens],
  ["previous_turns", h.previous.turns],
  ["previous_active_hosts", h.previous.activeHosts],
  ["previous_median_tokens_per_sec", h.previous.medianTokensPerSec],
];

const rangeRows = (stats: RangeStats): Array<Array<Cell>> => {
  const { first, last } = stats;
  const span = `${first}/${last}`;

  return [
    ...headlineRows(stats.headline).map(([metric, value]): Array<Cell> => [
      "headline",
      span,
      "",
      metric,
      value,
    ]),
    ...SCOPES.flatMap((scope) => shareRows(`model_share_${scope}`, stats.modelShare[scope])),
    ...shareRows("lab_share", stats.labShare),
    ...stats.reach.map((row): Array<Cell> => ["reach", span, row.group, "share", row.share]),
    ...stats.preference.map((row): Array<Cell> => [
      "preference",
      span,
      row.group,
      "share",
      row.share,
    ]),
    ...stats.speed.flatMap((row): Array<Array<Cell>> => [
      ["speed", span, row.group, "tokens_per_sec", row.tokensPerSec],
      ["speed", span, row.group, "first_token_ms", row.ttftMs],
      ["speed", span, row.group, "turns", row.turns],
      ["speed", span, row.group, "output_tokens", row.outputTokens],
      [
        "speed",
        span,
        row.group,
        "est_spend_usd",
        row.spendUsd === null ? null : Number(row.spendUsd.toFixed(2)),
      ],
    ]),
    ...(["harness", "os", "performanceClass"] as const).flatMap((dimension) =>
      stats.mix[dimension].map((row): Array<Cell> => [
        `mix_${dimension}`,
        span,
        row.bucket,
        "host_share",
        row.share,
      ])
    ),
    ...stats.harnesses.flatMap((row): Array<Array<Cell>> => [
      ["harnesses", span, row.harness, "output_tokens", row.outputTokens],
      ["harnesses", span, row.harness, "turns", row.turns],
      ["harnesses", span, row.harness, "reach", row.reach],
    ]),
  ];
};

/** Long format: one value per line, `#` lines first with the licence and the floor. */
export const toCsv = (snapshot: StatsSnapshot, range: Range): string => {
  const stats = snapshot.ranges[`${range}`];

  const floor =
    snapshot.floor === 0
      ? "No minimum host count applies."
      : `On each day, groups with fewer than ${snapshot.floor} eligible hosts are Other.`;

  const header = [
    `# ${LICENSE.attribution}. Licensed ${LICENSE.name}: ${LICENSE.url}`,
    ...(snapshot.sample ? ["# Sample data: synthetic figures, not real usage."] : []),
    `# Through ${snapshot.through}. ${floor} Spend is estimated at API list prices fetched ${snapshot.pricesFetchedAt}.`,
    "table,day,group,metric,value",
  ];

  return `${[...header, ...rangeRows(stats).map((row) => row.map(cell).join(","))].join("\n")}\n`;
};

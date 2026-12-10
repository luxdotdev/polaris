/**
 * Syncs and verifies the generated every-metric table in `product-telemetry.mdx`
 * against `metricsTable()` from `@polaris/telemetry` (ADR 0142, ENG-1391).
 */
import { formatMetricsMarkdown, type MetricDocRow, metricsTable } from "@polaris/telemetry";

export const TELEMETRY_DOC_SLUG = "product-telemetry";

export const METRICS_TABLE_START = "{/* BEGIN GENERATED: metricsTable() */}";

export const METRICS_TABLE_END = "{/* END GENERATED: metricsTable() */}";

export type MetricsTableDrift =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "missing-markers" | "table-drifted";
      readonly expected: string;
      readonly actual: string | null;
    };

/** Renders the schema-derived GFM table without surrounding markers. */
export function renderMetricsTable(rows: readonly MetricDocRow[] = metricsTable()): string {
  return formatMetricsMarkdown(rows).trim();
}

/** Renders the complete generated MDX block including start/end markers. */
export function renderMetricsTableBlock(rows: readonly MetricDocRow[] = metricsTable()): string {
  return [METRICS_TABLE_START, "", renderMetricsTable(rows), "", METRICS_TABLE_END].join("\n");
}

function findMarkerBounds(mdx: string): { readonly start: number; readonly end: number } | null {
  const start = mdx.indexOf(METRICS_TABLE_START);

  if (start === -1) return null;
  const end = mdx.indexOf(METRICS_TABLE_END, start + METRICS_TABLE_START.length);

  if (end === -1) return null;

  return { start, end };
}

/** Extracts the trimmed Markdown table between the generated markers, or null if absent. */
export function extractMetricsTable(mdx: string): string | null {
  const bounds = findMarkerBounds(mdx);

  if (bounds === null) return null;

  return mdx.slice(bounds.start + METRICS_TABLE_START.length, bounds.end).trim();
}

/** Replaces the generated block in `mdx` with the current `metricsTable()` output. */
export function syncMetricsTable(
  mdx: string,
  rows: readonly MetricDocRow[] = metricsTable()
): string {
  const bounds = findMarkerBounds(mdx);

  if (bounds === null)
    throw new Error(
      `Missing generated markers (${METRICS_TABLE_START} ... ${METRICS_TABLE_END}) in ${TELEMETRY_DOC_SLUG}.mdx`
    );

  const before = mdx.slice(0, bounds.start);
  const after = mdx.slice(bounds.end + METRICS_TABLE_END.length);

  return `${before}${renderMetricsTableBlock(rows)}${after}`;
}

/** Checks whether the every-metric table in `mdx` matches `metricsTable()` byte-for-byte. */
export function checkMetricsTableDrift(
  mdx: string,
  rows: readonly MetricDocRow[] = metricsTable()
): MetricsTableDrift {
  const expected = renderMetricsTable(rows);
  const actual = extractMetricsTable(mdx);

  if (actual === null) return { ok: false, reason: "missing-markers", expected, actual };

  if (actual !== expected) return { ok: false, reason: "table-drifted", expected, actual };

  return { ok: true };
}

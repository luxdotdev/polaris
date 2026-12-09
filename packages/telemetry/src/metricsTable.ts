/**
 * Docs table generator derived directly from the `TelemetryReport` Effect Schema
 * (ADR 0142, ENG-1382). Keeps `/docs/product-telemetry` mechanically in sync with the schema.
 */
import { Option, Schema } from "effect";
import { TelemetryTier } from "./consent.ts";
import {
  AgentUsageEntry,
  ErrorCounter,
  FeatureCounter,
  HarnessVersionEntry,
  HourlyTelemetryReport,
  TelemetryEnvironment,
  TelemetryHistograms,
} from "./schema.ts";

export interface MetricDocRow {
  readonly name: string;
  readonly type: string;
  readonly description: string;
  readonly tier: TelemetryTier;
  readonly buckets?: ReadonlyArray<number>;
}

/** Items Polaris promises never to collect (ADR 0142, DESIGN.md T1 & /docs/product-telemetry). */
export const NEVER_COLLECTED: ReadonlyArray<string> = [
  "Prompts, assistant output, reasoning traces, or tool arguments",
  "File paths, repository names, branch names, or Workspace names",
  "Host names, Account names, emails, or IP addresses (dropped at ingest)",
  "URLs, free-text error messages, or environment variables",
  "Heap snapshots or native minidumps",
  "Model spend or billing data (API-equivalent estimates are computed server-side from token totals)",
];

const AnnotationPayload = Schema.Struct({
  description: Schema.NonEmptyString,
  telemetryTier: TelemetryTier,
  telemetryUnit: Schema.optionalKey(Schema.String),
  telemetryFormat: Schema.optionalKey(Schema.String),
  telemetryBuckets: Schema.optionalKey(Schema.Array(Schema.Number)),
});

const decodeAnnotations = Schema.decodeUnknownOption(AnnotationPayload);

const JsonSchemaNode = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  const: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
  enum: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
  pattern: Schema.optionalKey(Schema.String),
  anyOf: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  items: Schema.optionalKey(Schema.Unknown),
});

const decodeJsonSchemaNode = Schema.decodeUnknownOption(JsonSchemaNode);

const formatEnumValues = (values: ReadonlyArray<string | number>): string => {
  if (values.length <= 6) return `enum (${values.join(" | ")})`;

  return `enum (${values.length} values, e.g. ${values.slice(0, 3).join(", ")})`;
};

const formatSchemaType = (
  schema: Schema.Top,
  unit: string | undefined,
  format: string | undefined,
  buckets: ReadonlyArray<number> | undefined
): string => {
  if (buckets !== undefined) {
    const unitPart = unit === undefined ? "" : `${unit}; `;

    return `histogram (${unitPart}buckets: ${buckets.join(", ")}, +Inf)`;
  }

  if (format !== undefined) return format;

  const doc = Schema.toJsonSchemaDocument(schema);
  const parsed = decodeJsonSchemaNode(doc.schema);

  if (Option.isNone(parsed)) return "structured";
  const node = parsed.value;

  if (node.const !== undefined) return `literal (${String(node.const)})`;

  if (node.enum !== undefined) return formatEnumValues(node.enum);

  if (node.type === "integer") return unit === undefined ? "integer (>= 0)" : `integer (${unit})`;

  if (node.type === "string" && node.pattern !== undefined) return "formatted id / semver";

  if (node.type === "array") return "array";

  return node.type ?? "structured";
};

const readAnnotatedField = (name: string, field: Schema.Top): MetricDocRow | null => {
  const annotations = decodeAnnotations(Schema.resolveAnnotations(field));

  if (Option.isNone(annotations)) return null;
  const meta = annotations.value;

  const row: MetricDocRow =
    meta.telemetryBuckets === undefined
      ? {
          name,
          type: formatSchemaType(field, meta.telemetryUnit, meta.telemetryFormat, undefined),
          description: meta.description,
          tier: meta.telemetryTier,
        }
      : {
          name,
          type: formatSchemaType(
            field,
            meta.telemetryUnit,
            meta.telemetryFormat,
            meta.telemetryBuckets
          ),
          description: meta.description,
          tier: meta.telemetryTier,
          buckets: meta.telemetryBuckets,
        };

  return row;
};

const collectStructFields = (
  prefix: string,
  fields: Record<string, Schema.Top>,
  out: Array<MetricDocRow>
) => {
  for (const [key, field] of Object.entries(fields)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    const row = readAnnotatedField(path, field);

    if (row !== null) out.push(row);
  }
};

/** Generates the complete every-metric documentation table directly from the Effect Schema. */
export const metricsTable = (): ReadonlyArray<MetricDocRow> => {
  const rows: Array<MetricDocRow> = [];

  collectStructFields("", HourlyTelemetryReport.fields, rows);
  collectStructFields("environment", TelemetryEnvironment.fields, rows);
  collectStructFields("environment.harnesses[]", HarnessVersionEntry.fields, rows);
  collectStructFields("histograms", TelemetryHistograms.fields, rows);
  collectStructFields("usage[]", AgentUsageEntry.fields, rows);
  collectStructFields("features[]", FeatureCounter.fields, rows);
  collectStructFields("errors[]", ErrorCounter.fields, rows);

  return rows;
};

const escapeMarkdownCell = (value: string): string => value.replaceAll("|", "\\|");

/** Renders `metricsTable()` as a GitHub-Flavored Markdown table for `/docs/product-telemetry`. */
export const formatMetricsMarkdown = (
  rows: ReadonlyArray<MetricDocRow> = metricsTable()
): string => {
  const header = ["| Metric | Type | Tier | Description |", "| --- | --- | --- | --- |"];

  const body = rows.map(
    (row) =>
      `| \`${escapeMarkdownCell(row.name)}\` | ${escapeMarkdownCell(row.type)} | \`${row.tier}\` | ${escapeMarkdownCell(row.description)} |`
  );

  return [...header, ...body].join("\n");
};

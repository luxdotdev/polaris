/** The Telemetry MCP's catalog and its calls (README: Tools). */
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { Schema } from "effect";
import type { DashboardFilters } from "../../../../(internal)/telemetry/_lib/filters";
import { dashboardQuery, type Sources } from "../../../../(internal)/telemetry/_lib/sources";
import {
  filtersOf,
  OverviewInput,
  parseOverview,
  parseQuery,
  QueryInput,
  VIEW_BY,
  type Arguments,
  type Finding,
} from "./input";
import { render, type Report } from "./report";
import { overviewAnswer, queryAnswer } from "./views";

const annotations = { readOnlyHint: true, openWorldHint: false };

const inputSchema = (schema: Schema.Top) => ({
  ...Schema.toJsonSchemaDocument(schema).schema,
  type: "object" as const,
});

export const TOOLS: Array<Tool> = [
  {
    name: "telemetry_overview",
    description:
      'What needs attention in Polaris\'s Product Telemetry: Nightly regressions against Stable, crash rates and how many installations report. Call it first for an open question such as "how is Nightly doing?". Reads only.',
    inputSchema: inputSchema(OverviewInput),
    annotations,
  },
  {
    name: "telemetry_query",
    description:
      "One Product Telemetry view in detail: latency, budgets, tokens, adoption, onboarding or crashes. Use it when you know what to measure. Returns totals and percentiles, never single reports, crash stacks or anything that identifies an installation. Reads only.",
    inputSchema: inputSchema(QueryInput),
    annotations,
  },
];

export const failure = (finding: Finding): CallToolResult => ({
  content: [{ type: "text", text: `${finding.code}: ${finding.message}\nFix: ${finding.fix}` }],
  isError: true,
  structuredContent: { findings: [finding] },
});

export const UNAVAILABLE: Finding = {
  code: "E-TELEMETRY-SOURCE",
  message: "the telemetry store didn't answer",
  fix: "Call again in a minute; if it repeats, tell the user.",
};

const NOT_CONFIGURED: Finding = {
  code: "E-TELEMETRY-SOURCE",
  message: "this site has no telemetry store configured",
  fix: "Tell the user to set TELEMETRY_AXIOM_QUERY_TOKEN and TELEMETRY_AXIOM_DATASET.",
};

const ORIGINS = {
  live: "Live Reports",
  seed: "Seeded backfill, not real use",
  both: "Live Reports mixed with the seeded backfill",
} as const;

const scopeOf = (filters: DashboardFilters, sources: Sources, channels: string) =>
  [
    sources.kind === "fixtures" ? "Made-up development data" : ORIGINS[filters.origin],
    `last ${filters.range} days`,
    channels,
    filters.appVersion === null ? "every version" : `version ${filters.appVersion}`,
    ...(filters.performanceClass === null ? [] : [`${filters.performanceClass} Performance Class`]),
  ].join(" · ");

const answered = (report: Report): CallToolResult => {
  const { text, structured } = render(report);

  return { content: [{ type: "text", text }], structuredContent: structured };
};

const overview = async (args: Arguments, sources: Sources) => {
  const input = parseOverview(args);

  if (!input.ok) return failure(input.finding);
  const filters = filtersOf(input.value);
  const answer = await overviewAnswer(sources, dashboardQuery(filters, sources));

  return answered({ ...answer, scope: scopeOf(filters, sources, "Stable and Nightly") });
};

const query = async (args: Arguments, sources: Sources) => {
  const input = parseQuery(args);

  if (!input.ok) return failure(input.finding);
  const { view, by } = input.value;
  const filters = filtersOf(input.value);
  const channels = filters.channel === "all" ? "every channel" : `${filters.channel} only`;

  const answer = await queryAnswer(
    sources,
    dashboardQuery(filters, sources),
    by ?? VIEW_BY[view][0] ?? "model",
    input.value
  );

  return answered({ ...answer, scope: scopeOf(filters, sources, channels) });
};

const CALLS = new Map([
  ["telemetry_overview", overview],
  ["telemetry_query", query],
]);

/** Null when no tool has that name. */
export async function callTool(
  name: string,
  args: Arguments,
  sources: Sources | null
): Promise<CallToolResult | null> {
  const call = CALLS.get(name);

  if (call === undefined) return null;

  return sources === null
    ? failure(NOT_CONFIGURED)
    : call(args, sources).catch(() => failure(UNAVAILABLE));
}

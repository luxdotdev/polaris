import { LatencyDimension } from "@polaris/telemetry/query";
import { Option, Schema } from "effect";
import { LatencyView } from "../_components/views/latency";
import { NotConfigured, Shell } from "../_components/shell";
import { hrefWith, param, type SearchParams } from "../_lib/filters";
import { dashboard, dashboardMetadata } from "../_lib/page";
import { latencyView } from "../_lib/views";

export const generateMetadata = dashboardMetadata("Latency");

const decodeBy = Schema.decodeUnknownOption(LatencyDimension);

export default async function LatencyPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const { admin, params, filters, query, sources } = await dashboard(searchParams);

  if (sources === null) return <NotConfigured />;

  const by = Option.getOrElse(decodeBy(param(params, "by")), () => "model" as const);
  const rows = await latencyView(sources, query, by);

  return (
    <Shell
      active="latency"
      filters={filters}
      extra={{ by }}
      source={sources.kind}
      login={admin.login}
    >
      <LatencyView
        rows={rows}
        by={by}
        byHref={(option) => hrefWith("/telemetry/latency", filters, {}, { by: option })}
      />
    </Shell>
  );
}

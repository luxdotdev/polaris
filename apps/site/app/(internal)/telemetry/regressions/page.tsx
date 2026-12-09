import { RegressionsView } from "../_components/views/regressions";
import { NotConfigured, Shell } from "../_components/shell";
import type { SearchParams } from "../_lib/filters";
import { regressionMonitors } from "../_lib/monitor";
import { dashboard, dashboardMetadata } from "../_lib/page";
import { regressionsView } from "../_lib/views";

export const generateMetadata = dashboardMetadata("Regressions");

export default async function RegressionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const { admin, filters, query, sources } = await dashboard(searchParams);

  if (sources === null) return <NotConfigured />;

  const dataset = process.env.TELEMETRY_AXIOM_DATASET ?? "telemetry-reports";

  return (
    <Shell
      active="regressions"
      filters={filters}
      source={sources.kind}
      login={admin.login}
      channelFilter={false}
    >
      <RegressionsView
        data={await regressionsView(sources, query)}
        monitors={regressionMonitors(dataset, [])}
      />
    </Shell>
  );
}

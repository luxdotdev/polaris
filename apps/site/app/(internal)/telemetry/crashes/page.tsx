import { CrashesView } from "../_components/views/crashes";
import { NotConfigured, Shell } from "../_components/shell";
import type { SearchParams } from "../_lib/filters";
import { dashboard, dashboardMetadata } from "../_lib/page";
import { crashesView } from "../_lib/views";

export const generateMetadata = dashboardMetadata("Crashes");

export default async function CrashesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const { admin, filters, query, sources } = await dashboard(searchParams);

  if (sources === null) return <NotConfigured />;

  return (
    <Shell active="crashes" filters={filters} source={sources.kind} login={admin.login}>
      <CrashesView data={await crashesView(sources, query)} />
    </Shell>
  );
}

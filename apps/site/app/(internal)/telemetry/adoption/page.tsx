import { AdoptionView } from "../_components/views/adoption";
import { NotConfigured, Shell } from "../_components/shell";
import type { SearchParams } from "../_lib/filters";
import { dashboard, dashboardMetadata } from "../_lib/page";
import { adoptionView } from "../_lib/views";

export const generateMetadata = dashboardMetadata("Feature adoption");

export default async function AdoptionPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const { admin, filters, query, sources } = await dashboard(searchParams);

  if (sources === null) return <NotConfigured />;

  return (
    <Shell active="adoption" filters={filters} source={sources.kind} login={admin.login}>
      <AdoptionView data={await adoptionView(sources, query)} />
    </Shell>
  );
}

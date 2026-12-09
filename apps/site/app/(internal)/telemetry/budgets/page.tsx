import { BudgetsView } from "../_components/views/budgets";
import { NotConfigured, Shell } from "../_components/shell";
import type { SearchParams } from "../_lib/filters";
import { dashboard, dashboardMetadata } from "../_lib/page";
import { budgetsView } from "../_lib/views";

export const generateMetadata = dashboardMetadata("Desktop budgets");

export default async function BudgetsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const { admin, filters, query, sources } = await dashboard(searchParams);

  if (sources === null) return <NotConfigured />;

  return (
    <Shell active="budgets" filters={filters} source={sources.kind} login={admin.login}>
      <BudgetsView data={await budgetsView(sources, query)} />
    </Shell>
  );
}

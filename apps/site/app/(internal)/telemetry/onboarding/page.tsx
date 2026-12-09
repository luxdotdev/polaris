import { OnboardingView } from "../_components/views/adoption";
import { NotConfigured, Shell } from "../_components/shell";
import type { SearchParams } from "../_lib/filters";
import { dashboard, dashboardMetadata } from "../_lib/page";
import { funnelView } from "../_lib/views";

export const generateMetadata = dashboardMetadata("Onboarding");

export default async function OnboardingPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const { admin, filters, query, sources } = await dashboard(searchParams);

  if (sources === null) return <NotConfigured />;

  return (
    <Shell active="onboarding" filters={filters} source={sources.kind} login={admin.login}>
      <OnboardingView steps={await funnelView(sources, query)} />
    </Shell>
  );
}

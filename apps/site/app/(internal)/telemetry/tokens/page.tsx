import { TokensView } from "../_components/views/tokens";
import { NotConfigured, Shell } from "../_components/shell";
import { hrefWith, param, type SearchParams } from "../_lib/filters";
import { dashboard, dashboardMetadata } from "../_lib/page";
import { shareView, type ShareMeasure } from "../_lib/views";

export const generateMetadata = dashboardMetadata("Tokens and Models");

export default async function TokensPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const { admin, params, filters, query, sources } = await dashboard(searchParams);

  if (sources === null) return <NotConfigured />;

  const measure: ShareMeasure = param(params, "measure") === "turns" ? "turns" : "outputTokens";

  return (
    <Shell
      active="tokens"
      filters={filters}
      extra={{ measure }}
      source={sources.kind}
      login={admin.login}
    >
      <TokensView
        view={await shareView(sources, query, measure)}
        measure={measure}
        measureHref={(option) => hrefWith("/telemetry/tokens", filters, {}, { measure: option })}
      />
    </Shell>
  );
}

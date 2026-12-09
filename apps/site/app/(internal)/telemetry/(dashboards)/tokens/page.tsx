import { SessionStartKind } from "@polaris/telemetry";
import { Option, Schema } from "effect";
import { TokensView } from "../../_components/views/tokens";
import { NotConfigured, Shell } from "../../_components/shell";
import { hrefWith, param, type SearchParams } from "../../_lib/filters";
import { dashboard, dashboardMetadata } from "../../_lib/page";
import { shareView, type ShareMeasure } from "../../_lib/views";

export const generateMetadata = dashboardMetadata("Tokens and Models");

export default async function TokensPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const { params, filters, query, sources } = await dashboard(searchParams);

  if (sources === null) return <NotConfigured />;

  const measure: ShareMeasure = param(params, "measure") === "turns" ? "turns" : "outputTokens";

  const sessionStart = Option.getOrNull(
    Schema.decodeUnknownOption(SessionStartKind)(param(params, "sessionStart"))
  );

  const extra = { measure, sessionStart: sessionStart ?? "" };

  const link = (changes: Readonly<Record<string, string>>) =>
    hrefWith("/telemetry/tokens", filters, extra, changes);

  return (
    <Shell active="tokens" filters={filters} extra={extra} source={sources.kind}>
      <TokensView
        view={await shareView(sources, query, measure, sessionStart)}
        measure={measure}
        measureHref={(option) => link({ measure: option })}
        sessionStart={sessionStart}
        sessionStartHref={(option) => link({ sessionStart: option ?? "" })}
      />
    </Shell>
  );
}

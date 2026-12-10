/** What every dashboard page does first: the admin gate, then filters and the data source. */
import type { Metadata } from "next";
import { requireAdmin, type Admin } from "../../../../lib/telemetry/adminSession";
import { parseFilters, toQueryFilter, type DashboardFilters, type SearchParams } from "./filters";
import { sourcesFromEnv, type Sources } from "./sources";
import type { TelemetryQueryFilter } from "@polaris/telemetry/query";
import { dashboardWindowEnd } from "./aggregateCache";

/** Behind the gate too: static metadata would reach a non-admin's 404 in the RSC payload. */
export const dashboardMetadata = (title: string) => async (): Promise<Metadata> => {
  await requireAdmin();

  return { title: `${title} · Product telemetry`, robots: { index: false, follow: false } };
};

export interface Dashboard {
  readonly admin: Admin;
  readonly params: SearchParams;
  readonly filters: DashboardFilters;
  readonly query: TelemetryQueryFilter;
  readonly sources: Sources | null;
}

export async function dashboard(searchParams: Promise<SearchParams>): Promise<Dashboard> {
  const admin = await requireAdmin();
  const params = await searchParams;
  const filters = parseFilters(params);
  const sources = sourcesFromEnv(process.env, fetch);
  const query = toQueryFilter(filters);

  return {
    admin,
    params,
    filters,
    query:
      sources?.kind === "axiom" ? { ...query, endTime: dashboardWindowEnd(Date.now()) } : query,
    sources,
  };
}

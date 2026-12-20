/**
 * The Vulnerability linked to a route: one whose Route location names this Service (by name or
 * folder) and the route as `METHOD /path`. Open ones first, then the highest Severity.
 */
import type { ExposureRoute, ExposureService, Vulnerability } from "@polaris/protocol";
import { SEVERITIES } from "@polaris/ui";
import { Predicate } from "effect";
import { useMemo } from "react";
import { useVulnerabilityBook } from "../../vulnerabilities/data/hooks.tsx";
import { bookOf } from "../../vulnerabilities/model/view.ts";
import { routeKey } from "../model/routes.ts";
import type { ExposureAt } from "../model/store.ts";

const rank = (v: Vulnerability) => (v.status === "open" ? 0 : 10) + SEVERITIES.indexOf(v.severity);

/** Each route key of `service` to its linked Vulnerability, from the Workspace's records. */
export const linkRoutes = (
  service: Pick<ExposureService, "id" | "name">,
  vulnerabilities: ReadonlyArray<Vulnerability>
): ReadonlyMap<string, Vulnerability> => {
  const out = new Map<string, Vulnerability>();

  for (const v of vulnerabilities)
    for (const location of v.locations) {
      if (!Predicate.isTagged(location, "Route") || location.route === null) continue;

      if (location.service !== service.name && location.service !== service.id) continue;
      const held = out.get(location.route);

      if (held === undefined || rank(v) < rank(held)) out.set(location.route, v);
    }

  return out;
};

export const useLinkedVulnerabilities = (at: ExposureAt, service: ExposureService) => {
  const resource = useVulnerabilityBook({ hostKey: at.hostKey, workspaceId: at.workspaceId }, null);

  const records = bookOf(resource)?.vulnerabilities ?? null;

  return useMemo(() => {
    const links = linkRoutes(service, records ?? []);

    return (route: ExposureRoute): Vulnerability | null => links.get(routeKey(route)) ?? null;
  }, [service, records]);
};

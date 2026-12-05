/**
 * Which group each route sits in (DESIGN.md, Exposure → Routes): a probe's answer outranks what
 * the code implies, and a route whose probe contradicts its code differs.
 */
import type { ExposureRoute, ExposureService } from "@polaris/protocol";

export type RouteGroup = "differs" | "open" | "signed-in";

const READS = new Set(["GET", "HEAD", "*"]);

/** Only reads are probed; writes never are (apps/daemon/src/exposure/README.md, Probe). */
export const isRead = (route: ExposureRoute) => READS.has(route.method.toUpperCase());

/** What a probe settled: reached without signing in, refused for sign-in, or nothing either way. */
const probed = (route: ExposureRoute): "open" | "sign-in" | null => {
  const outcome = route.probe?.outcome;

  return outcome === "open" || outcome === "sign-in" ? outcome : null;
};

export const differs = (route: ExposureRoute) => {
  const answer = probed(route);

  return (
    (route.signIn === "required" && answer === "open") ||
    (route.signIn === "public" && answer === "sign-in")
  );
};

export const groupOf = (route: ExposureRoute): RouteGroup => {
  if (differs(route)) return "differs";
  const answer = probed(route);

  if (answer === "open") return "open";

  if (answer === "sign-in") return "signed-in";

  return route.signIn === "required" ? "signed-in" : "open";
};

/** Whether anyone can reach it without signing in, as far as the probe or the code says. */
const reachable = (route: ExposureRoute) => {
  const answer = probed(route);

  return answer === null ? route.signIn !== "required" : answer === "open";
};

export interface ServiceCounts {
  readonly routes: number;
  /** Reachable without signing in, by the probe or else the code. */
  readonly open: number;
  /** Of those, how many a probe confirmed. */
  readonly confirmed: number;
  readonly differs: number;
  /** Reachable reads with no probe yet: the summary's "not yet probed" and the button's n. */
  readonly unprobed: number;
  /** Reachable writes: never probed (only GET, HEAD and `*` are). */
  readonly writes: number;
  /** Reachable reads a probe answered without settling it (404, an error, no answer…). */
  readonly unsettled: number;
}

export const countService = (service: ExposureService): ServiceCounts => {
  const routes = service.routes;
  const open = routes.filter(reachable);
  const unconfirmed = open.filter((r) => probed(r) !== "open");

  return {
    routes: routes.length,
    open: open.length,
    confirmed: open.length - unconfirmed.length,
    differs: routes.filter(differs).length,
    unprobed: unconfirmed.filter((r) => isRead(r) && r.probe === null).length,
    writes: unconfirmed.filter((r) => !isRead(r)).length,
    unsettled: unconfirmed.filter((r) => isRead(r) && r.probe !== null).length,
  };
};

export type Grouped = Readonly<Record<RouteGroup, ReadonlyArray<ExposureRoute>>>;

const matches = (route: ExposureRoute, text: string) => {
  const needle = text.trim().toLowerCase();

  return (
    needle === "" ||
    route.path.toLowerCase().includes(needle) ||
    route.handler.file.toLowerCase().includes(needle) ||
    route.method.toLowerCase() === needle
  );
};

/** The Service's routes in their groups, in the code's order, filtered by path, file or method. */
export const groupRoutes = (routes: ReadonlyArray<ExposureRoute>, text: string): Grouped => {
  const out: Record<RouteGroup, ExposureRoute[]> = { differs: [], open: [], "signed-in": [] };

  for (const route of routes) if (matches(route, text)) out[groupOf(route)].push(route);

  return out;
};

/** A route's key in a Service: its method and path, as a Vulnerability's Route location names it. */
export const routeKey = (route: Pick<ExposureRoute, "method" | "path">) =>
  `${route.method} ${route.path}`;

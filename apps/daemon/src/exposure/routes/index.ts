/** A Service's routes from its code, each with what the code implies about sign-in. */
import {
  MAX_SERVICE_ROUTES,
  type ExposureRoute,
  type ScanLimit,
  type ServiceFramework,
} from "@polaris/protocol";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { chainRoutes } from "./chain.ts";
import { effectRoutes } from "./effect.ts";
import { nextRoutes } from "./next.ts";
import { pathBudget, type FoundRoute, type Guard, type SourceFile } from "./source.ts";

export { isSource, type SourceFile } from "./source.ts";

/** The longest guard label a reason quotes: a label is code, and may be any size. */
const MAX_LABEL_CHARS = 120;

const at = (guard: Guard) => {
  const label =
    guard.label.length > MAX_LABEL_CHARS
      ? `${guard.label.slice(0, MAX_LABEL_CHARS)}…`
      : guard.label;

  return `${label} (${guard.file}:${guard.line})`;
};

/** The strongest claim the guards support: a `required` guard (only Next.js middleware gives one) wins, then any unclear one. */
const settle = (route: FoundRoute): ExposureRoute => {
  const required = route.guards.find((guard) => guard.signIn === "required");
  const unclear = route.guards.find((guard) => guard.signIn === "unclear");

  const base = {
    method: route.method,
    path: route.path,
    handler: { file: route.file, line: route.line },
    probe: null,
  };

  if (required !== undefined)
    return { ...base, signIn: "required", reason: `Guarded by ${at(required)}` };

  if (unclear !== undefined)
    return {
      ...base,
      signIn: "unclear",
      reason: `${at(unclear)} ${unclear.note ?? "lets anonymous requests through"}`,
    };

  if (route.inline !== undefined)
    return {
      ...base,
      signIn: "unclear",
      reason: `The handler reads ${route.inline.label}; whether it refuses without it is for the probe to settle`,
    };

  return { ...base, signIn: "public", reason: "No guard, middleware or handler check for sign-in" };
};

const order = (a: ExposureRoute, b: ExposureRoute) =>
  a.path.localeCompare(b.path) || a.method.localeCompare(b.method);

export interface ServiceRoutes {
  readonly routes: ReadonlyArray<ExposureRoute>;
  readonly incomplete: ReadonlyArray<ScanLimit>;
}

/** Every route the Service's frameworks declare, one per method and path, sorted by path. */
export const serviceRoutes = (
  napi: AstGrep,
  service: string,
  frameworks: ReadonlyArray<ServiceFramework>,
  sources: ReadonlyArray<SourceFile>,
  paths = pathBudget()
): ServiceRoutes => {
  const chained =
    frameworks.includes("express") || frameworks.includes("hono")
      ? chainRoutes(napi, sources, paths)
      : { routes: [], truncated: false };

  const effect = frameworks.includes("effect")
    ? effectRoutes(napi, sources, paths)
    : { routes: [], truncated: false };

  const found = [
    ...(frameworks.includes("next") ? nextRoutes(napi, service, sources, paths) : []),
    ...chained.routes,
    ...effect.routes,
  ];

  const unique = new Map<string, ExposureRoute>();

  for (const route of found) {
    const id = `${route.method} ${route.path}`;

    if (!unique.has(id)) unique.set(id, settle(route));
  }

  const routes = [...unique.values()].sort(order);

  return {
    routes: routes.slice(0, MAX_SERVICE_ROUTES),
    incomplete: [
      ...(chained.truncated || effect.truncated ? ["walk" as const] : []),
      ...(routes.length > MAX_SERVICE_ROUTES || paths.dropped ? ["routes" as const] : []),
    ],
  };
};

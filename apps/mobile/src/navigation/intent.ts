/**
 * What the router does with a URL from outside the app (`src/app/+native-intent.ts`): the widgets'
 * links (`src/widgets/links.ts`) become our paths. Pure.
 */
import { routeOfLink } from "../widgets/links.ts";
import { hrefOf, TAB_HREFS } from "./href.ts";
import type { Route } from "./route.ts";

export type Intent =
  /** The router goes to this path: at launch, over the tabs (the root layout's anchor). */
  | { readonly kind: "path"; readonly path: string }
  /** The app is running: Sessions with nothing over it, then the Route on top. */
  | { readonly kind: "open"; readonly route: Route };

const OURS = /^polaris:\/\/[^/?#]/u;

export const intentOf = (url: string, initial: boolean): Intent => {
  const route = routeOfLink(url);

  // A link in our scheme that names nothing we have opens Sessions, never the router's not-found.
  if (route === null) return { kind: "path", path: OURS.test(url) ? TAB_HREFS.sessions : url };

  return initial ? { kind: "path", path: hrefOf(route) } : { kind: "open", route };
};

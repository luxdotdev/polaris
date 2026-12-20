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
  | { readonly kind: "open"; readonly route: Route }
  /** The app is running and the link isn't a widget's (a dev link): the screen in front stays. */
  | { readonly kind: "stay" };

const OURS = /^polaris:\/\/[^/?#]/u;

export const intentOf = (url: string, initial: boolean): Intent => {
  const route = routeOfLink(url);

  if (route === null) {
    if (!OURS.test(url)) return { kind: "path", path: url };

    // At launch a link that names nothing we have opens Sessions, never the router's not-found.
    return initial ? { kind: "path", path: TAB_HREFS.sessions } : { kind: "stay" };
  }

  return initial ? { kind: "path", path: hrefOf(route) } : { kind: "open", route };
};

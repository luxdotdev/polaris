/**
 * The app's moves over a router (ADR 0145), apart from the router itself: the same code runs over
 * Expo Router in the app and over its reducers in tests.
 */
import { type LaunchRoute, HOSTS_HREF, hrefOf, inFront, launchHrefs, TAB_HREFS } from "./href.ts";
import type { Route } from "./route.ts";

/** What the moves need of Expo Router's `router`. */
export interface RouterPort {
  readonly canDismiss: () => boolean;
  readonly dismissAll: () => void;
  readonly canGoBack: () => boolean;
  readonly back: () => void;
  readonly navigate: (href: string, options?: { readonly withAnchor?: boolean }) => void;
  readonly push: (href: string) => void;
  readonly replace: (href: string) => void;
}

export interface Moves {
  /** Sessions with nothing over it, then `route` on top: whatever was open is closed. */
  readonly openRoute: (route: Route) => void;
  /** Hosts on the Settings tab, from anywhere; its back returns to Settings. */
  readonly openHosts: () => void;
  /** A development build's launch route, each path over its layout's anchor. */
  readonly launch: (route: LaunchRoute) => void;
  readonly push: (route: Route) => void;
  /** Pushes `route` unless it is the screen already in front (`top`). */
  readonly show: (top: Route, route: Route) => void;
  /** Swaps the top screen for `route`. */
  readonly replace: (route: Route) => void;
  readonly back: () => void;
  readonly openNewSession: (workspaceId?: string) => void;
}

export const movesOver = (router: RouterPort): Moves => {
  const push = (route: Route) => router.push(hrefOf(route));
  // With its anchor: a stack that isn't mounted yet still gets its first screen underneath.
  const enter = (href: string) => router.navigate(href, { withAnchor: true });

  return {
    openRoute: (route) => {
      if (router.canDismiss()) router.dismissAll();
      router.navigate(TAB_HREFS.sessions);

      if (route.screen !== "tabs") push(route);
    },
    openHosts: () => enter(HOSTS_HREF),
    launch: (route) => launchHrefs(route).forEach(enter),
    push,
    show: (top, route) => {
      if (!inFront(top, route)) push(route);
    },
    replace: (route) => router.replace(hrefOf(route)),
    back: () => {
      if (router.canGoBack()) router.back();
    },
    openNewSession: (workspaceId) =>
      push({ screen: "newSession", workspaceId: workspaceId ?? null }),
  };
};

/**
 * `go`, for a screen's late callbacks: it runs only while that screen is still the one in front.
 * A new agent session that starts after its screen was left must not replace what came after.
 */
export const whileFocused =
  <Args extends ReadonlyArray<unknown>>(isFocused: () => boolean, go: (...args: Args) => void) =>
  (...args: Args): void => {
    if (isFocused()) go(...args);
  };

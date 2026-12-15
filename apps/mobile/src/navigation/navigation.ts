/**
 * The app's navigation over Expo Router (ADR 0145): a native stack over the system tabs. Screens
 * push Routes; `top` is the Route the router has in front, which DuoShell arranges by.
 */
import { router, useGlobalSearchParams, useSegments } from "expo-router";
import { useMemo, useState } from "react";
import {
  type HomeTab,
  HOSTS_HREF,
  hrefOf,
  routeKey,
  routeOfFocus,
  TAB_HREFS,
  tabOfFocus,
} from "./href.ts";
import type { Route } from "./route.ts";

export type { HomeTab, Route };

export interface Navigation {
  /** The Route in front; every tab screen is `{ screen: "tabs" }`. */
  readonly top: Route;
  readonly tab: HomeTab;
  readonly selectTab: (tab: HomeTab) => void;
  /** Hosts on the Settings tab, from anywhere; its back returns to Settings. */
  readonly openHosts: () => void;
  readonly push: (route: Route) => void;
  /** Swaps the top screen for `route`. */
  readonly replace: (route: Route) => void;
  readonly back: () => void;
  /** Opens a route from outside the app (a notification): Sessions, or the route on top of it. */
  readonly open: (route: Route) => void;
  /** Opens a new agent session; `workspaceId` preselects one. */
  readonly openNewSession: (workspaceId?: string) => void;
}

const push = (route: Route) => router.push(hrefOf(route));

/** Sessions with nothing over it, then `route` on top: whatever was open is closed. */
export const openRoute = (route: Route) => {
  if (router.canDismiss()) router.dismissAll();
  router.navigate(TAB_HREFS.sessions);

  if (route.screen !== "tabs") push(route);
};

const actions: Omit<Navigation, "top" | "tab"> = {
  selectTab: (tab) => router.navigate(TAB_HREFS[tab]),
  openHosts: () => router.navigate(HOSTS_HREF),
  push,
  replace: (route) => router.replace(hrefOf(route)),
  back: () => {
    if (router.canGoBack()) router.back();
  },
  open: openRoute,
  openNewSession: (workspaceId) => push({ screen: "newSession", workspaceId: workspaceId ?? null }),
};

/** Under the router's root (the root layout and everything it draws). */
export const useNavigation = (): Navigation => {
  const segments = useSegments();
  const params = useGlobalSearchParams();
  const focused = routeOfFocus(segments, params);
  const tab = tabOfFocus(segments);
  // Kept while its path is the same: the router hands out new segments and params each render.
  const [top, setTop] = useState(focused);

  if (routeKey(top) !== routeKey(focused)) setTop(focused);

  return useMemo(() => ({ top, tab, ...actions }), [top, tab]);
};

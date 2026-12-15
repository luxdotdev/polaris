/**
 * The app's navigation over Expo Router (ADR 0145): a native stack over the system tabs. Screens
 * push Routes; `top` is the Route the router has in front, which DuoShell arranges by.
 */
import {
  router,
  useGlobalSearchParams,
  useNavigation as useScreen,
  useSegments,
} from "expo-router";
import { useMemo, useState } from "react";
import { type HomeTab, routeKey, routeOfFocus, tabOfFocus } from "./href.ts";
import { type Moves, type ScreenMoves, movesOver, screenMoves } from "./moves.ts";
import type { Route } from "./route.ts";

export type { HomeTab, Route };

export interface Navigation extends Pick<
  Moves,
  "openHosts" | "push" | "replace" | "back" | "openNewSession"
> {
  /** The Route in front; every tab screen is `{ screen: "tabs" }`. */
  readonly top: Route;
  readonly tab: HomeTab;
  /** Pushes `route` unless it is the screen already in front. */
  readonly show: (route: Route) => void;
}

const moves = movesOver(router);

/** Opens a route from outside the app (a notification, a widget): Sessions, or the route over it. */
export const openRoute = moves.openRoute;

/** A development build's `-polarisDevRoute`. */
export const openLaunchRoute = moves.launch;

/** Under the router's root (the root layout and everything it draws). */
export const useNavigation = (): Navigation => {
  const segments = useSegments();
  const params = useGlobalSearchParams();
  const focused = routeOfFocus(segments, params);
  const tab = tabOfFocus(segments);
  // Kept while its path is the same: the router hands out new segments and params each render.
  const [top, setTop] = useState(focused);

  if (routeKey(top) !== routeKey(focused)) setTop(focused);

  return useMemo(
    () => ({
      top,
      tab,
      openHosts: moves.openHosts,
      push: moves.push,
      show: (route) => moves.show(top, route),
      replace: moves.replace,
      back: moves.back,
      openNewSession: moves.openNewSession,
    }),
    [top, tab]
  );
};

/** In a route's screen: its Back, and its late moves, which do nothing once it was left. */
export const useScreenMoves = (): ScreenMoves => {
  const screen = useScreen();

  return useMemo(() => screenMoves(screen, moves.back), [screen]);
};

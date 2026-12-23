/**
 * The app's navigation over Expo Router (ADR 0145): a native stack over the system tabs. Screens
 * push Routes; `top` is the Route the router has in front, which DuoShell arranges by.
 */
import {
  router,
  useGlobalSearchParams,
  useNavigation as useScreen,
  useRootNavigationState,
  useSegments,
} from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { focusAt, focusOf, type HomeTab } from "./href.ts";
import { type Moves, type ScreenMoves, type ScreenPort, movesOver, screenMoves } from "./moves.ts";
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
  // Under a sheet, the screen it covers is in front: a card first mounted in a sheet sees it too.
  const stack = useRootNavigationState()?.routes[0]?.state;

  // Kept while its path is the same: the router hands out new segments and params each render.
  const [focus, setFocus] = useState(() => focusAt(segments, params, stack));

  const next = focusOf(focus, segments, params, stack);

  if (next !== focus) setFocus(next);

  const { top, tab } = next;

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
  // Every route's screen is on a native stack, which sends the transition events a ScreenPort hears.
  const screen = useScreen<ScreenPort>();
  const late = useMemo(() => screenMoves(screen, moves.back), [screen]);

  useEffect(() => {
    const stop = late.follow();

    return stop;
  }, [late]);

  return late;
};

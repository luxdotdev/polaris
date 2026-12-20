/**
 * The app's moves over a router (ADR 0145), apart from the router itself: the same code runs over
 * Expo Router in the app and over its reducers in tests.
 */
import {
  type LaunchRoute,
  type StackScreen,
  HOSTS_HREF,
  hrefOf,
  inFront,
  launchHrefs,
  screenOf,
  TAB_HREFS,
} from "./href.ts";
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
  /** Sends Back when there is a screen to go back to, and says whether it did. */
  readonly back: () => boolean;
  readonly openNewSession: (workspaceId?: string) => void;
}

export const movesOver = (router: RouterPort): Moves => {
  const push = (route: Route) => router.push(hrefOf(route));
  // With its anchor: a stack that isn't mounted yet still gets its first screen underneath.
  const enter = (href: string) => router.navigate(href, { withAnchor: true });

  return {
    openRoute: (route) => {
      if (router.canDismiss()) router.dismissAll();
      router.navigate(route.screen === "devices" ? TAB_HREFS.settings : TAB_HREFS.sessions);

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
      const sent = router.canGoBack();

      if (sent) router.back();

      return sent;
    },
    openNewSession: (workspaceId) =>
      push({ screen: "newSession", workspaceId: workspaceId ?? null }),
  };
};

/** A replace addressed to one screen instance: its stack swaps that screen, or nothing. */
export interface ReplaceScreen {
  readonly type: "REPLACE";
  readonly payload: StackScreen;
  /** The stack's key; with it the stack replaces the action's source, not whatever is on top. */
  readonly target: string;
}

/** A Back addressed to one screen instance: its stack removes that screen, or does nothing. */
export interface LeaveScreen {
  readonly type: "GO_BACK";
  /** The stack's key; with it the stack pops the action's source, not whatever is on top. */
  readonly target: string;
}

/** What a screen's late moves need of its own navigation object (Expo Router's `useNavigation`). */
export interface ScreenPort {
  readonly isFocused: () => boolean;
  /** The stack this screen is on. */
  readonly getState: () => { readonly key: string } | undefined;
  /** Queues an action with this screen as its source. */
  readonly dispatch: (action: ReplaceScreen | LeaveScreen) => void;
}

/**
 * Removes this screen and nothing else (a sheet closing, RV5): a push queued before it stays on
 * top, and a screen already gone makes it a no-op.
 */
export const leaveScreen = (screen: Pick<ScreenPort, "getState" | "dispatch">): void => {
  const stack = screen.getState();

  if (stack !== undefined) screen.dispatch({ type: "GO_BACK", target: stack.key });
};

export interface ScreenMoves {
  /** The screen's Back: once it is sent, `replace` does nothing. */
  readonly back: () => void;
  /** Swaps this screen for `route` while it is in front and Back was not sent from it. */
  readonly replace: (route: Route) => void;
}

/**
 * One screen's late moves (ENG-1658). A new agent session that starts after its screen was left
 * replaces nothing: not the tabs under a Back still in the router's queue, nor what came after.
 */
export const screenMoves = (screen: ScreenPort, back: Moves["back"]): ScreenMoves => {
  let left = false;

  return {
    back: () => {
      if (back()) left = true;
    },
    replace: (route) => {
      const stack = screen.getState();

      if (left || stack === undefined || !screen.isFocused()) return;
      screen.dispatch({ type: "REPLACE", payload: screenOf(route), target: stack.key });
    },
  };
};

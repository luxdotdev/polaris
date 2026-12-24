/**
 * A `RouterPort` over Expo Router's own code, for tests: the route tree is built from the files in
 * `src/app`, hrefs are resolved by its resolver, and the root stack is reduced by its StackRouter.
 * The tabs' and Settings' own navigators are not run: `entered` is what the resolver asked of them.
 * Expo Router queues every action and reduces the queue in an effect; `hold` and `drain` stand for that.
 * The native stack's events are sent as react-native-screens 4.30.1 does on iOS (`RNSScreen.mm`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { getLinkingConfig } from "expo-router/build/getLinkingConfig.js";
import { getRoutes } from "expo-router/build/getRoutes.js";
import { getNavigateAction } from "expo-router/build/global-state/getNavigationAction.js";
import {
  type NavigationState,
  type PartialState,
  StackRouter,
} from "expo-router/build/react-navigation/routers/index.js";
import { Predicate, Schema } from "effect";
import { isSheetParams } from "../sheet/registry.ts";
import { type RootStack, type RouteParams, routeOfFocus } from "./href.ts";
import type { ListenToScreen, RouterPort, ScreenPort, ScreenTransition } from "./moves.ts";
import type { Route } from "./route.ts";

const APP = join(import.meta.dir, "../app");

const FILES = [...new Glob("**/*.{ts,tsx}").scanSync(APP)].map((file) => `./${file}`);

/** A layout's `unstable_settings` anchor, read from its source: the modules need React Native. */
const anchorOf = (file: string): string | undefined =>
  /unstable_settings\s*=\s*\{\s*anchor:\s*"([^"]+)"/u.exec(
    readFileSync(join(APP, file), "utf8")
  )?.[1];

const loadRoute = (file: string) => {
  const anchor = anchorOf(file);
  const screen = { default: () => null };

  return anchor === undefined ? screen : { ...screen, unstable_settings: { anchor } };
};

const context = Object.assign(loadRoute, { keys: () => FILES, resolve: String, id: APP });

const Params = Schema.Record(Schema.String, Schema.String);

interface Entered {
  readonly name: string;
  readonly params: RouteParams;
  /** The route names the resolver put on each navigator under this route, outermost first. */
  readonly under: ReadonlyArray<ReadonlyArray<string>>;
}

const underOf = (
  state: PartialState<NavigationState> | NavigationState | undefined
): ReadonlyArray<ReadonlyArray<string>> => {
  if (state === undefined) return [];
  const focused = state.routes[state.index ?? state.routes.length - 1];

  return [state.routes.map((route) => route.name), ...underOf(focused?.state)];
};

/** One presented `sheet/[id]` screen instance. */
export interface SheetScreenRoute {
  readonly key: string;
  readonly id: string;
  readonly generation: number;
}

/** A swipe back the finger still holds: the router has heard nothing of it yet. */
export interface Swipe {
  /** Let go short of the edge: the screen settles back. */
  readonly cancel: () => void;
  /** The screen is gone, and the native stack pops it by its key. */
  readonly finish: () => void;
}

type ScreenEvent = Parameters<ListenToScreen>[0] | "focus" | "gestureCancel";

type Send = (type: ScreenEvent, closing?: boolean) => void;

const SheetParams = Schema.Struct({ id: Schema.String, generation: Schema.String });

export interface TestRouter extends RouterPort {
  /** The root stack's Routes, bottom first. */
  readonly stack: () => ReadonlyArray<Route>;
  /** The root stack's route names, bottom first; a sheet is `sheet/[id]` with its id. */
  readonly names: () => ReadonlyArray<string>;
  /** The root stack as `useRootNavigationState` holds it under the root. */
  readonly rootStack: () => RootStack;
  /** The key of the root stack's top route: a screen instance. */
  readonly topKey: () => string;
  readonly isFocused: (key: string) => boolean;
  /** The navigation object of the screen instance `key`, as `useNavigation` hands it out. */
  readonly screen: (key: string) => ScreenPort;
  /** Starts a swipe back on the screen in front. */
  readonly swipeBack: () => Swipe;
  /** From here on actions wait in the queue, as they do until Expo Router's drain effect runs. */
  readonly hold: () => void;
  /** The drain effect: reduces the queued actions in order, each against the state before it. */
  readonly drain: () => void;
  /** What the last `navigate` asked of the navigators under the root stack. */
  readonly entered: () => ReadonlyArray<ReadonlyArray<string>>;
  /** Actions the root stack refused, e.g. a Back with nothing under it. */
  readonly unhandled: () => ReadonlyArray<string>;
  /** The sheet screens on the root stack, as `SheetScreen` reads its params, bottom first. */
  readonly sheetScreens: () => ReadonlyArray<SheetScreenRoute>;
  /** Each root stack the reducer committed, as `names` reads it, oldest first. */
  readonly commits: () => ReadonlyArray<ReadonlyArray<string>>;
  /** Hears each committed root stack, as a screen re-renders when its navigator's state moves. */
  readonly subscribe: (listener: () => void) => () => void;
}

export const testRouter = (): TestRouter => {
  const routeNode = getRoutes(context, { ignoreEntryPoints: true, platform: "ios" });

  if (routeNode === null) throw new Error("src/app has no routes");

  const linking = getLinkingConfig(routeNode, context, {
    metaOnly: false,
    skipGenerated: false,
    sitemap: true,
    notFound: true,
  });

  const names = routeNode.children.map((child) => child.route);
  const root = StackRouter({ initialRouteName: "(tabs)" });
  const options = { routeNames: names, routeGetIdList: {} };

  let state = root.getStateForDeclaredRoutes(
    {
      type: "stack",
      key: "root",
      index: 0,
      routeNames: [],
      routes: [],
      routeKeySeq: 0,
      stale: false,
    },
    names
  );

  let entered: ReadonlyArray<ReadonlyArray<string>> = [];
  const unhandled: Array<string> = [];
  const commits: Array<ReadonlyArray<string>> = [];
  const listeners = new Set<() => void>();
  const heard = new Map<string, Set<Send>>();

  const queue: Array<() => void> = [];
  let held = false;

  // An action a screen sends as it hears of a change is reduced too, by the next effect.
  const drain = () => {
    for (let run = queue.shift(); run !== undefined; run = queue.shift()) run();
  };

  const enqueue = (run: () => void) => {
    queue.push(run);

    if (!held) drain();
  };

  const send = (key: string | undefined, ...event: Parameters<Send>) => {
    for (const listener of [...(heard.get(key ?? "") ?? [])]) listener(...event);
  };

  /** What the screens hear when the one in front changes: focus, then the native transition. */
  const moved = (from: typeof state, swiped: boolean) => {
    const was = from.routes[from.index];
    const now = state.routes[state.index];

    if (was?.key === now?.key) return;
    send(now?.key, "focus");

    // A form sheet leaves the card under it on screen, so that card hears no transition.
    if (swiped || isSheetParams(was?.params) || isSheetParams(now?.params)) return;
    send(was?.key, "transitionStart", true);
    send(now?.key, "transitionStart", false);
    send(was?.key, "transitionEnd", true);
    send(now?.key, "transitionEnd", false);
  };

  const reduce = (action: Parameters<typeof root.getStateForAction>[1], swiped = false) => {
    const from = state;
    const result = root.getStateForAction(state, action, options);

    if (!Predicate.isString(result) && result !== null) {
      state = result.state;
      commits.push(namesOf());
      listeners.forEach((listener) => listener());
      moved(from, swiped);
    }
    // An action addressed to this stack that it refuses is a no-op, as in reduceNavigationTree.
    else if (!("target" in action) || action.target !== state.key) unhandled.push(action.type);
  };

  const namesOf = () =>
    state.routes
      .slice(0, state.index + 1)
      .map((route) =>
        isSheetParams(route.params) ? `${route.name} ${route.params.id}` : route.name
      );

  /** The root route an href resolves to, as Expo Router's `router.navigate` works it out. */
  const resolve = (href: string, withAnchor: boolean | undefined): Entered => {
    const container: NavigationState = {
      type: "stack",
      key: "container",
      index: 0,
      routeNames: ["__root"],
      routes: [{ key: "__root", name: "__root", state }],
      routeKeySeq: 0,
      stale: false,
    };

    const resolved = getNavigateAction(
      href,
      {},
      { registry: new Map(), routeNode, linking },
      "NAVIGATE",
      withAnchor,
      undefined,
      undefined,
      container
    );

    if (resolved.status !== "action")
      throw new Error(`${href} resolves to nothing (${resolved.status})`);

    const target = Schema.decodeUnknownSync(
      Schema.Struct({
        payload: Schema.Struct({
          state: Schema.Struct({
            routes: Schema.NonEmptyArray(
              Schema.Struct({
                name: Schema.String,
                params: Schema.optional(Schema.Unknown),
                state: Schema.optional(Schema.Unknown),
              })
            ),
          }),
        }),
      })
    )(resolved.action).payload.state.routes.at(-1);

    if (target === undefined) throw new Error(`${href} names no route`);

    return {
      name: target.name,
      params: Schema.is(Params)(target.params) ? target.params : {},
      // SAFETY: the resolver builds this nested state; only its route names are read.
      under: underOf(target.state as PartialState<NavigationState> | undefined),
    };
  };

  const top = () => {
    const route = state.routes[state.index];

    if (route === undefined) throw new Error("the root stack is empty");

    return route;
  };

  return {
    canDismiss: () => state.index > 0,
    canGoBack: () => state.index > 0,
    dismissAll: () => enqueue(() => reduce({ type: "POP_TO_TOP" })),
    back: () => enqueue(() => reduce({ type: "GO_BACK" })),
    navigate: (href, navigateOptions) =>
      enqueue(() => {
        const target = resolve(href, navigateOptions?.withAnchor);

        entered = target.under;
        reduce({ type: "NAVIGATE", payload: { name: target.name, params: target.params } });
      }),
    push: (href) =>
      enqueue(() => {
        const target = resolve(href, undefined);

        reduce({ type: "PUSH", payload: { name: target.name, params: target.params } });
      }),
    replace: (href) =>
      enqueue(() => {
        const target = resolve(href, undefined);

        reduce({ type: "REPLACE", payload: { name: target.name, params: target.params } });
      }),
    screen: (key) => ({
      isFocused: () => top().key === key,
      getState: () => state,
      dispatch: (action) => enqueue(() => reduce({ ...action, source: key })),
      addListener: (type: ScreenEvent, listener: (event: ScreenTransition) => void) => {
        const all = heard.get(key) ?? new Set<Send>();

        const hear: Send = (sent, closing = false) => {
          if (sent === type) listener({ data: { closing } });
        };

        heard.set(key, all.add(hear));

        return () => all.delete(hear);
      },
    }),
    swipeBack: () => {
      const { key } = top();
      const under = state.routes[state.index - 1]?.key;

      if (under === undefined) throw new Error("nothing is under the screen to swipe back to");
      send(key, "transitionStart", true);
      send(under, "transitionStart", false);

      return {
        cancel: () => send(key, "gestureCancel"),
        finish: () => {
          send(under, "transitionEnd", false);
          enqueue(() =>
            reduce({ type: "POP", payload: { count: 1 }, source: key, target: state.key }, true)
          );
          send(key, "transitionEnd", true);
        },
      };
    },
    hold: () => {
      held = true;
    },
    drain,
    stack: () =>
      state.routes
        .slice(0, state.index + 1)
        .map((route) =>
          routeOfFocus(route.name.split("/"), Schema.is(Params)(route.params) ? route.params : {})
        ),
    names: namesOf,
    sheetScreens: () =>
      state.routes
        .slice(0, state.index + 1)
        .flatMap((route) =>
          Schema.is(SheetParams)(route.params)
            ? [{ key: route.key, id: route.params.id, generation: Number(route.params.generation) }]
            : []
        ),
    rootStack: () => state,
    topKey: () => top().key,
    isFocused: (key) => top().key === key,
    entered: () => entered,
    unhandled: () => unhandled,
    commits: () => commits,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };
};

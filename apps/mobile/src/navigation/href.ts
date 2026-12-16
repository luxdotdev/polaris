/**
 * Routes and the router's paths, both ways (ADR 0145): the href a Route opens, and the Route the
 * router's focused segments stand for. Pure, so the shell, DuoShell and their tests share it.
 */
import { Predicate, Schema } from "effect";
import { SHEET_ROUTE } from "../sheet/registry.ts";
import type { Route } from "./route.ts";

/** The tabs in the system tab bar, in order. */
export const HOME_TABS = ["sessions", "review", "settings"] as const;

export type HomeTab = (typeof HOME_TABS)[number];

/** Each tab's root path. */
export const TAB_HREFS: Readonly<Record<HomeTab, string>> = {
  sessions: "/",
  review: "/review",
  settings: "/settings",
};

/** Hosts, a screen on the Settings tab's own stack, so the tab bar stays (MX-AD, ENG-567). */
export const HOSTS_HREF = "/settings/hosts";

const HOME: Route = { screen: "tabs" };

const query = (pairs: ReadonlyArray<readonly [string, string | null | undefined]>): string => {
  const kept = pairs.flatMap(([name, value]) =>
    value == null ? [] : [`${name}=${encodeURIComponent(value)}`]
  );

  return kept.length === 0 ? "" : `?${kept.join("&")}`;
};

const part = encodeURIComponent;

/** The path that opens `route`; ids are encoded, so a Host id with a slash stays one segment. */
export const hrefOf = (route: Route): string => {
  switch (route.screen) {
    case "tabs":
      return TAB_HREFS.sessions;
    case "thread":
      return `/thread/${part(route.hostId)}/${part(route.sessionId)}${query([["rise", route.rise === true ? "1" : null]])}`;
    case "newSession":
      return `/new-session${query([
        ["workspaceId", route.workspaceId],
        ["hostId", route.hostId],
      ])}`;
    case "constellation":
      return `/constellation/${part(route.hostId)}/${part(route.constellationId)}`;
    case "review":
      return `/session-review/${part(route.hostId)}/${part(route.sessionId)}${query([["turnId", route.turnId]])}`;
    case "link":
      return "/link";
    case "devices":
      return `/devices${query([["hostId", route.hostId]])}`;
    case "telemetry":
      return "/telemetry";
  }
};

/** A screen on the root stack: its route file's name and the params that file reads. */
export interface StackScreen {
  readonly name: string;
  readonly params: Readonly<Record<string, string>>;
}

const given = (params: Readonly<Record<string, string | null | undefined>>) =>
  Object.fromEntries(
    Object.entries(params).flatMap(([name, value]) => (value == null ? [] : [[name, value]]))
  );

/** The root stack's screen for `route`, for an action that names it instead of resolving an href. */
export const screenOf = (route: Route): StackScreen => {
  switch (route.screen) {
    case "tabs":
      return { name: "(tabs)", params: {} };
    case "thread":
      return {
        name: "thread/[hostId]/[sessionId]",
        params: given({
          hostId: route.hostId,
          sessionId: route.sessionId,
          rise: route.rise === true ? "1" : null,
        }),
      };
    case "newSession":
      return {
        name: "new-session",
        params: given({ workspaceId: route.workspaceId, hostId: route.hostId }),
      };
    case "constellation":
      return {
        name: "constellation/[hostId]/[constellationId]",
        params: { hostId: route.hostId, constellationId: route.constellationId },
      };
    case "review":
      return {
        name: "session-review/[hostId]/[sessionId]",
        params: given({
          hostId: route.hostId,
          sessionId: route.sessionId,
          turnId: route.turnId,
        }),
      };
    case "link":
      return { name: "link", params: {} };
    case "devices":
      return { name: "devices", params: given({ hostId: route.hostId }) };
    case "telemetry":
      return { name: "telemetry", params: {} };
  }
};

/** The router's params: one value, or several when a name repeats. */
export type RouteParams = Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;

const one = (params: RouteParams, name: string): string | null => {
  const value = params[name];
  const first = Predicate.isString(value) ? value : value?.[0];

  return first === undefined || first === "" ? null : first;
};

const threadOf = (params: RouteParams): Route => {
  const hostId = one(params, "hostId");
  const sessionId = one(params, "sessionId");

  if (hostId === null || sessionId === null) return HOME;

  return one(params, "rise") === "1"
    ? { screen: "thread", hostId, sessionId, rise: true }
    : { screen: "thread", hostId, sessionId };
};

const newSessionOf = (params: RouteParams): Route => {
  const hostId = one(params, "hostId");
  const workspaceId = one(params, "workspaceId");

  return hostId === null
    ? { screen: "newSession", workspaceId }
    : { screen: "newSession", workspaceId, hostId };
};

const constellationOf = (params: RouteParams): Route => {
  const hostId = one(params, "hostId");
  const constellationId = one(params, "constellationId");

  return hostId === null || constellationId === null
    ? HOME
    : { screen: "constellation", hostId, constellationId };
};

const reviewOf = (params: RouteParams): Route => {
  const hostId = one(params, "hostId");
  const sessionId = one(params, "sessionId");

  return hostId === null || sessionId === null
    ? HOME
    : { screen: "review", hostId, sessionId, turnId: one(params, "turnId") };
};

/**
 * The Route on top, from the router's focused segments (`useSegments`) and params. Every tab
 * screen, Hosts included, is the tabs; a path that is none of ours is too.
 */
export const routeOfFocus = (segments: ReadonlyArray<string>, params: RouteParams): Route => {
  switch (segments[0]) {
    case "thread":
      return threadOf(params);
    case "new-session":
      return newSessionOf(params);
    case "constellation":
      return constellationOf(params);
    case "session-review":
      return reviewOf(params);
    case "link":
      return { screen: "link" };
    case "devices": {
      const hostId = one(params, "hostId");

      return hostId === null ? { screen: "devices" } : { screen: "devices", hostId };
    }

    case "telemetry":
      return { screen: "telemetry" };
    default:
      return HOME;
  }
};

/** The tab in front, from the focused segments; Sessions while a pushed screen covers the tabs. */
export const tabOfFocus = (segments: ReadonlyArray<string>): HomeTab => {
  if (segments[0] !== "(tabs)") return "sessions";

  return segments[1] === "review" || segments[1] === "settings" ? segments[1] : "sessions";
};

/** One value for a Route, so an effect that depends on the Route on top runs only when it changes. */
export const routeKey = (route: Route): string => hrefOf(route);

/** A thread is its agent session, whether or not it rose in from a new one. */
const settled = (route: Route): Route =>
  route.screen === "thread"
    ? { screen: "thread", hostId: route.hostId, sessionId: route.sessionId }
    : route;

/** Whether `route` is the screen already in front, so opening it again would stack a copy. */
export const inFront = (top: Route, route: Route): boolean =>
  routeKey(settled(top)) === routeKey(settled(route));

/** A development build's `-polarisDevRoute`: where it opens, for screenshots. */
export const LaunchRoute = Schema.Literals(["hosts", "review", "settings", "telemetry"]);

export type LaunchRoute = typeof LaunchRoute.Type;

/** The paths a launch route opens, in order: telemetry is pushed over the Settings tab. */
export const launchHrefs = (route: LaunchRoute): ReadonlyArray<string> => {
  switch (route) {
    case "hosts":
      return [HOSTS_HREF];
    case "review":
      return [TAB_HREFS.review];
    case "settings":
      return [TAB_HREFS.settings];
    case "telemetry":
      return [TAB_HREFS.settings, hrefOf({ screen: "telemetry" })];
  }
};

/** Whether a thread's params say it just started from a new agent session (MX-AS). */
export const risesIn = Schema.is(Schema.Struct({ rise: Schema.Literal("1") }));

/** What is in front: the Route DuoShell arranges by, and the tab. */
export interface Focus {
  readonly top: Route;
  readonly tab: HomeTab;
}

/** The root layout's stack, as far as `focusBelowSheets` reads it. */
export interface RootStack {
  readonly index?: number;
  readonly routes: ReadonlyArray<{
    readonly name: string;
    readonly params?: object | undefined;
    readonly state?:
      | { readonly index?: number; readonly routes: ReadonlyArray<{ readonly name: string }> }
      | undefined;
  }>;
}

const isParams = Schema.is(Schema.Record(Schema.String, Schema.String));

/** What is in front under the sheets on the root stack: the screen they were presented over. */
export const focusBelowSheets = (stack: RootStack): Focus | undefined => {
  const shown = stack.routes.slice(0, (stack.index ?? stack.routes.length - 1) + 1);
  const route = shown.findLast((candidate) => candidate.name !== SHEET_ROUTE);

  if (route === undefined) return undefined;
  const inner = route.state;
  const tab = inner?.routes[inner.index ?? 0]?.name;
  const segments = [...route.name.split("/"), ...(tab === undefined ? [] : [tab])];
  const params = isParams(route.params) ? route.params : {};

  return { top: routeOfFocus(segments, params), tab: tabOfFocus(segments) };
};

const underSheet = (segments: ReadonlyArray<string>, stack: RootStack | undefined) =>
  segments[0] === "sheet" && stack !== undefined ? focusBelowSheets(stack) : undefined;

/** The focus `segments` stand for; under a sheet, the screen it covers on the root `stack`. */
export const focusAt = (
  segments: ReadonlyArray<string>,
  params: RouteParams,
  stack?: RootStack
): Focus =>
  underSheet(segments, stack) ?? { top: routeOfFocus(segments, params), tab: tabOfFocus(segments) };

/**
 * The focus after the router's focus moves to `segments`. A sheet (`sheet/[id]`) keeps the focus
 * of the screen under it: read off the root `stack`, else `previous`.
 */
export const focusOf = (
  previous: Focus,
  segments: ReadonlyArray<string>,
  params: RouteParams,
  stack?: RootStack
): Focus => {
  const next =
    segments[0] === "sheet" ? (underSheet(segments, stack) ?? previous) : focusAt(segments, params);

  return routeKey(next.top) === routeKey(previous.top) && next.tab === previous.tab
    ? previous
    : next;
};

import { describe, expect, test } from "bun:test";
import { arrangementOf } from "../duo/arrangement.ts";
import type { Posture } from "../duo/posture.ts";
import { Schema } from "effect";
import {
  focusBelowSheets,
  focusOf,
  hrefOf,
  LaunchRoute,
  launchHrefs,
  risesIn,
  routeKey,
  routeOfFocus,
  tabOfFocus,
} from "./href.ts";
import type { Route } from "./route.ts";

/**
 * What the router reports for a path: its file's segments, and the params decoded. Written out
 * per route, as `src/app` lays them out, so a renamed route file fails here.
 */
interface Focused {
  readonly route: Route;
  readonly href: string;
  readonly segments: ReadonlyArray<string>;
  readonly params: Record<string, string>;
}

const FOCUSED: Array<Focused> = [
  {
    route: { screen: "thread", hostId: "mac/studio 1", sessionId: "s1" },
    href: "/thread/mac%2Fstudio%201/s1",
    segments: ["thread", "[hostId]", "[sessionId]"],
    params: { hostId: "mac/studio 1", sessionId: "s1" },
  },
  {
    route: { screen: "thread", hostId: "h", sessionId: "s", rise: true },
    href: "/thread/h/s?rise=1",
    segments: ["thread", "[hostId]", "[sessionId]"],
    params: { hostId: "h", sessionId: "s", rise: "1" },
  },
  {
    route: { screen: "newSession", workspaceId: null },
    href: "/new-session",
    segments: ["new-session"],
    params: {},
  },
  {
    route: { screen: "newSession", workspaceId: "ws 1", hostId: "h" },
    href: "/new-session?workspaceId=ws%201&hostId=h",
    segments: ["new-session"],
    params: { workspaceId: "ws 1", hostId: "h" },
  },
  {
    route: { screen: "constellation", hostId: "h", constellationId: "c" },
    href: "/constellation/h/c",
    segments: ["constellation", "[hostId]", "[constellationId]"],
    params: { hostId: "h", constellationId: "c" },
  },
  {
    route: { screen: "review", hostId: "h", sessionId: "s", turnId: null },
    href: "/session-review/h/s",
    segments: ["session-review", "[hostId]", "[sessionId]"],
    params: { hostId: "h", sessionId: "s" },
  },
  {
    route: { screen: "review", hostId: "h", sessionId: "s", turnId: "t&1" },
    href: "/session-review/h/s?turnId=t%261",
    segments: ["session-review", "[hostId]", "[sessionId]"],
    params: { hostId: "h", sessionId: "s", turnId: "t&1" },
  },
  { route: { screen: "link" }, href: "/link", segments: ["link"], params: {} },
  { route: { screen: "telemetry" }, href: "/telemetry", segments: ["telemetry"], params: {} },
];

describe("a Route and the router's path", () => {
  test.each(FOCUSED)("$href opens its Route, ids encoded", ({ route, href }) => {
    expect(hrefOf(route)).toBe(href);
  });

  test.each(FOCUSED)("focused on $href, the Route on top is the one pushed", (focused) => {
    expect(routeOfFocus(focused.segments, focused.params)).toEqual(focused.route);
  });

  test.each([
    ["Sessions", ["(tabs)", "(sessions)"], "sessions"],
    ["Review", ["(tabs)", "review"], "review"],
    ["Settings", ["(tabs)", "settings"], "settings"],
    ["Hosts, under Settings", ["(tabs)", "settings", "hosts"], "settings"],
  ] as const)("%s is the tabs, on its tab", (_, segments, tab) => {
    expect(routeOfFocus(segments, {})).toEqual({ screen: "tabs" });
    expect(tabOfFocus(segments)).toBe(tab);
  });

  test("a path that is none of ours, or a thread missing an id, is the tabs", () => {
    expect(routeOfFocus(["+not-found"], {})).toEqual({ screen: "tabs" });
    expect(routeOfFocus(["thread", "[hostId]", "[sessionId]"], { hostId: "h" })).toEqual({
      screen: "tabs",
    });
  });

  test("a Route keeps one key while only the router's objects change", () => {
    const [thread] = FOCUSED;

    if (thread === undefined) throw new Error("no thread fixture");
    const again = routeOfFocus([...thread.segments], { ...thread.params });

    expect(routeKey(again)).toBe(routeKey(thread.route));
    expect(routeKey({ screen: "link" })).not.toBe(routeKey(thread.route));
  });
});

describe("DuoShell arranges by the router's focused route", () => {
  const half = { x: 0, y: 0, width: 400, height: 800 };
  const fold = { x: 400, y: 0, width: 40, height: 800 };
  const unfolded: Posture = { kind: "unfolded", first: half, second: half, division: fold };

  const halfFolded: Posture = {
    kind: "halfFolded",
    top: half,
    bottom: half,
    division: { x: 0, y: 400, width: 800, height: 40 },
  };

  const kindOn = (posture: Posture, segments: ReadonlyArray<string>, params = {}) =>
    arrangementOf(posture, routeOfFocus(segments, params)).kind;

  const thread = [["thread", "[hostId]", "[sessionId]"], { hostId: "h", sessionId: "s" }] as const;

  test("unfolded: a thread gets its Output, any other screen keeps the first pane", () => {
    expect(kindOn(unfolded, ...thread)).toBe("output");
    expect(
      kindOn(unfolded, ["constellation", "[hostId]", "[constellationId]"], {
        hostId: "h",
        constellationId: "c",
      })
    ).toBe("aside");
    expect(kindOn(unfolded, ["(tabs)", "settings", "hosts"])).toBe("aside");
  });

  test("half-folded: a thread is the laptop, the tabs the monitor, anything else unchanged", () => {
    expect(kindOn(halfFolded, ...thread)).toBe("laptop");
    expect(kindOn(halfFolded, ["(tabs)", "(sessions)"])).toBe("monitor");
    expect(kindOn(halfFolded, ["new-session"])).toBe("single");
  });

  test("a sheet over a thread keeps the thread in front, and its Output beside it", () => {
    const start = { top: routeOfFocus(...thread), tab: tabOfFocus(thread[0]) };
    const under = focusOf(start, ["sheet", "[id]"], { id: "s1", generation: "1" });

    expect(arrangementOf(unfolded, under.top).kind).toBe("output");
    expect(under.tab).toBe("sessions");
  });

  test("a sheet over the Settings tab keeps Settings; leaving it moves the focus on", () => {
    const settings = { top: { screen: "tabs" } as const, tab: "settings" as const };

    expect(focusOf(settings, ["sheet", "[id]"], { id: "s1" }).tab).toBe("settings");
    expect(focusOf(settings, ["link"], {}).top).toEqual({ screen: "link" });
  });
});

describe("the screen under the sheets on the root stack", () => {
  const sheet = { name: "sheet/[id]", params: { id: "s1", generation: "1" } };

  test("over the Settings tab: the tabs, on Settings", () => {
    const tabs = {
      name: "(tabs)",
      state: {
        index: 2,
        routes: [{ name: "(sessions)" }, { name: "review" }, { name: "settings" }],
      },
    };

    expect(focusBelowSheets({ index: 2, routes: [tabs, sheet, sheet] })).toEqual({
      top: { screen: "tabs" },
      tab: "settings",
    });
  });

  test("over a thread: the thread; a sheet already popped off the index is not in front", () => {
    const thread = {
      name: "thread/[hostId]/[sessionId]",
      params: { hostId: "h", sessionId: "s" },
    };

    const stack = { index: 1, routes: [{ name: "(tabs)" }, thread, sheet] };

    expect(focusBelowSheets(stack)?.top).toEqual({ screen: "thread", hostId: "h", sessionId: "s" });
  });
});

describe("a development build's launch route", () => {
  test("telemetry opens over the Settings tab; an unknown value opens nothing", () => {
    expect(launchHrefs("telemetry")).toEqual(["/settings", "/telemetry"]);
    expect(launchHrefs("hosts")).toEqual(["/settings/hosts"]);
    expect(Schema.is(LaunchRoute)("sessions")).toBe(false);
  });
});

test("only a thread started from a new agent session rises", () => {
  expect(risesIn({ hostId: "h", sessionId: "s", rise: "1" })).toBe(true);
  expect(risesIn({ hostId: "h", sessionId: "s" })).toBe(false);
  expect(risesIn(undefined)).toBe(false);
});

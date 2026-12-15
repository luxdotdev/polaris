import { describe, expect, test } from "bun:test";
import { openRequest } from "../inbox/open.ts";
import { LaunchRoute } from "./href.ts";
import { movesOver, whileFocused } from "./moves.ts";
import { testRouter } from "./router.testing.ts";
import type { Route } from "./route.ts";

const TABS: Route = { screen: "tabs" };

const thread: Route = { screen: "thread", hostId: "mac/studio 1", sessionId: "s1" };

const other: Route = { screen: "thread", hostId: "h2", sessionId: "s2" };

const review: Route = { screen: "review", hostId: "h2", sessionId: "s2", turnId: "t1" };

const newSession: Route = { screen: "newSession", workspaceId: null };

const app = () => {
  const router = testRouter();

  return { router, moves: movesOver(router) };
};

describe("every Route has a route file the router resolves its href to", () => {
  const ROUTES: Array<Route> = [
    thread,
    { ...thread, rise: true },
    { screen: "newSession", workspaceId: "w 1", hostId: "h/1" },
    newSession,
    { screen: "constellation", hostId: "h", constellationId: "c/1" },
    review,
    { screen: "review", hostId: "h", sessionId: "s", turnId: null },
    { screen: "link" },
    { screen: "telemetry" },
  ];

  test.each(ROUTES)("$screen is pushed over the tabs and reads back as itself", (route) => {
    const { router, moves } = app();

    moves.push(route);

    expect(router.stack()).toEqual([TABS, route]);
    expect(router.unhandled()).toEqual([]);
  });
});

describe("back and reset on the root stack", () => {
  test("back pops one screen at a time down to the tabs, and stops there", () => {
    const { router, moves } = app();

    moves.push(other);
    moves.push(review);
    moves.push({ screen: "telemetry" });
    moves.back();

    expect(router.stack()).toEqual([TABS, other, review]);

    moves.back();
    moves.back();
    moves.back();

    expect(router.stack()).toEqual([TABS]);
    expect(router.unhandled()).toEqual([]);
  });

  test("a link opened from three screens deep leaves its thread alone over the tabs", () => {
    const { router, moves } = app();

    moves.push(other);
    moves.push(review);
    moves.push({ screen: "telemetry" });
    moves.openRoute(thread);

    expect(router.stack()).toEqual([TABS, thread]);

    moves.back();

    expect(router.stack()).toEqual([TABS]);
  });

  test("the Home link closes whatever was open", () => {
    const { router, moves } = app();

    moves.push(other);
    moves.push(review);
    moves.openRoute(TABS);

    expect(router.stack()).toEqual([TABS]);
    expect(router.unhandled()).toEqual([]);
  });

  test("the thread a new agent session starts takes its place, and back reaches the tabs", () => {
    const { router, moves } = app();

    moves.openNewSession();
    moves.replace({ ...thread, rise: true });

    expect(router.stack()).toEqual([TABS, { ...thread, rise: true }]);

    moves.back();

    expect(router.stack()).toEqual([TABS]);
  });
});

describe("a new agent session that starts after its screen was left (RV1)", () => {
  /** The route's `onStarted`, bound to the screen instance in front when it was made. */
  const startedFrom = ({ router, moves }: ReturnType<typeof app>) => {
    const key = router.topKey();

    return whileFocused(
      () => router.isFocused(key),
      (started: Route) => moves.replace(started)
    );
  };

  test("Send, Back, then the Host answers: the tabs stay and nothing is replaced", () => {
    const shell = app();

    shell.moves.openNewSession();
    const onStarted = startedFrom(shell);

    shell.moves.back();
    onStarted({ ...thread, rise: true });

    expect(shell.router.stack()).toEqual([TABS]);

    shell.moves.push(other);
    shell.moves.back();

    expect(shell.router.stack()).toEqual([TABS]);
    expect(shell.router.unhandled()).toEqual([]);
  });

  test("it does not replace another new agent session opened meanwhile", () => {
    const shell = app();

    shell.moves.openNewSession();
    const first = startedFrom(shell);

    shell.moves.back();
    shell.moves.openNewSession("w2");
    const second = startedFrom(shell);

    first({ ...thread, rise: true });

    expect(shell.router.stack()).toEqual([TABS, { screen: "newSession", workspaceId: "w2" }]);

    second({ ...other, rise: true });

    expect(shell.router.stack()).toEqual([TABS, { ...other, rise: true }]);
  });

  test("nor a thread opened over the tabs meanwhile", () => {
    const shell = app();

    shell.moves.openNewSession();
    const onStarted = startedFrom(shell);

    shell.moves.back();
    shell.moves.push(other);
    onStarted({ ...thread, rise: true });

    expect(shell.router.stack()).toEqual([TABS, other]);
  });
});

describe("paths entered from outside their stack get its anchor underneath", () => {
  test("Hosts opens over Settings' first screen, so back returns to Settings", () => {
    const { router, moves } = app();

    moves.openHosts();

    // The tabs go to Settings, whose stack is asked for its first screen and then Hosts.
    expect(router.stack()).toEqual([TABS]);
    expect(router.entered()).toEqual([["settings"], ["index", "hosts"]]);
  });

  test.each([...LaunchRoute.literals])("-polarisDevRoute %s leaves a way back", (route) => {
    const { router, moves } = app();

    moves.launch(route);

    const stack = router.stack();
    const settings = router.entered().at(-1);

    if (route === "telemetry") expect(stack).toEqual([TABS, { screen: "telemetry" }]);
    else expect(stack).toEqual([TABS]);

    if (route === "hosts") expect(settings).toEqual(["index", "hosts"]);
  });
});

describe("opening a request from the needs you sheet", () => {
  const sheetOver = (top: Route) => {
    const shell = app();
    const sheet = { open: true };

    if (top.screen !== "tabs") shell.moves.push(top);

    const open = (request: { readonly hostId: string; readonly sessionId: string }) =>
      openRequest(
        {
          close: () => {
            sheet.open = false;
          },
          show: (route) => shell.moves.show(shell.router.stack().at(-1) ?? TABS, route),
        },
        request
      );

    return { ...shell, sheet, open };
  };

  test("from Sessions: the sheet closes and the thread opens", () => {
    const { router, sheet, open } = sheetOver(TABS);

    open({ hostId: "h2", sessionId: "s2" });

    expect(sheet.open).toBe(false);
    expect(router.stack()).toEqual([TABS, other]);
  });

  test.each([other, { ...other, rise: true }])(
    "over that same thread: the sheet closes and no second copy is pushed",
    (top) => {
      const { router, sheet, open } = sheetOver(top);

      open({ hostId: "h2", sessionId: "s2" });

      expect(sheet.open).toBe(false);
      expect(router.stack()).toEqual([TABS, top]);
    }
  );

  test("over another thread: the request's thread goes on top", () => {
    const { router, open } = sheetOver(thread);

    open({ hostId: "h2", sessionId: "s2" });

    expect(router.stack()).toEqual([TABS, thread, other]);
  });
});

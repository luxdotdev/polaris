import { describe, expect, test } from "bun:test";
import { session } from "../home/fixtures.testing.ts";
import type { SessionRow } from "../home/model/home.ts";
import { type InboxExit, menuInSheet, openRequest } from "../inbox/open.ts";
import { type MenuAction, sessionMenu } from "../menus/model.ts";
import { sheetHref } from "../sheet/registry.ts";
import { focusAt, focusOf, LaunchRoute } from "./href.ts";
import { leaveScreen, movesOver, screenMoves } from "./moves.ts";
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

/** The moves of the screen instance in front, as its route gets them from `useScreenMoves`. */
const screenInFront = ({ router }: ReturnType<typeof app>) => {
  const screen = screenMoves(router.screen(router.topKey()), router);

  screen.follow();

  return screen;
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
    { screen: "devices" },
    { screen: "devices", hostId: "mac/studio 1" },
  ];

  test.each(ROUTES)("$screen is pushed over the tabs and reads back as itself", (route) => {
    const { router, moves } = app();

    moves.push(route);

    expect(router.stack()).toEqual([TABS, route]);
    expect(router.unhandled()).toEqual([]);
  });

  test.each(ROUTES)("$screen takes the place of the screen that replaces itself", (route) => {
    const shell = app();

    shell.moves.openNewSession("w0");
    screenInFront(shell).replace(route);

    expect(shell.router.stack()).toEqual([TABS, route]);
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

  test("Open devices returns to Settings, not the session under the notification", () => {
    const { router, moves } = app();
    moves.push(other);
    const route = { screen: "devices", hostId: "studio" } as const;
    moves.openRoute(route);
    expect(router.stack()).toEqual([TABS, route]);
    expect(router.entered()[0]).toEqual(["settings"]);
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

describe("a new agent session that starts after its screen was left (RV1, RVF1)", () => {
  const started: Route = { ...thread, rise: true };

  test("Send, then the Host answers: the thread takes the screen's place", () => {
    const shell = app();

    shell.moves.openNewSession();
    const screen = screenInFront(shell);

    shell.router.hold();
    screen.replace(started);
    shell.router.drain();

    expect(shell.router.stack()).toEqual([TABS, started]);
  });

  test("Send, Back, then the Host answers: the tabs stay and nothing is replaced", () => {
    const shell = app();

    shell.moves.openNewSession();
    const screen = screenInFront(shell);

    screen.back();
    screen.replace(started);

    expect(shell.router.stack()).toEqual([TABS]);

    shell.moves.push(other);
    shell.moves.back();

    expect(shell.router.stack()).toEqual([TABS]);
    expect(shell.router.unhandled()).toEqual([]);
  });

  test("the Host answers while Back is still in the router's queue: the tabs stay", () => {
    const shell = app();

    shell.moves.openNewSession();
    const port = shell.router.screen(shell.router.topKey());
    const sent: Array<string> = [];

    const screen = screenMoves(
      {
        ...port,
        dispatch: (action) => {
          sent.push(action.type);
          port.dispatch(action);
        },
      },
      shell.router
    );

    shell.router.hold();
    screen.back();
    // Nothing was reduced yet, so the screen is still the one in front.
    expect(shell.router.stack()).toEqual([TABS, newSession]);
    screen.replace(started);
    shell.router.drain();

    expect(sent).toEqual(["GO_BACK"]);
    expect(shell.router.stack()).toEqual([TABS]);
    expect(shell.router.canGoBack()).toBe(false);
    expect(shell.router.unhandled()).toEqual([]);
  });

  /** Ways the screen goes that are not its own Back, each still queued when the Host answers. */
  const REMOVALS: Array<{
    readonly by: string;
    readonly remove: (shell: ReturnType<typeof app>) => void;
    readonly left: ReadonlyArray<Route>;
  }> = [
    { by: "a swipe back", remove: ({ router }) => router.back(), left: [TABS] },
    {
      by: "a link to another thread",
      remove: ({ moves }) => moves.openRoute(other),
      left: [TABS, other],
    },
  ];

  test.each(REMOVALS)("queued behind $by, its replace finds no screen", ({ remove, left }) => {
    const shell = app();

    shell.moves.openNewSession();
    const screen = screenInFront(shell);

    shell.router.hold();
    remove(shell);
    screen.replace(started);
    shell.router.drain();

    expect(shell.router.stack()).toEqual(left);
    expect(shell.router.unhandled()).toEqual([]);
  });

  test("Back while a push is still queued closes this screen, not the pushed one (ENG-1800)", () => {
    const shell = app();

    shell.moves.openNewSession();
    const screen = screenInFront(shell);

    shell.router.hold();
    shell.moves.push(other);
    screen.back();
    shell.router.drain();

    expect(shell.router.stack()).toEqual([TABS, other]);
    screen.replace(started);
    expect(shell.router.stack()).toEqual([TABS, other]);
    expect(shell.router.unhandled()).toEqual([]);
  });

  test("Back while its thread is still in the router's queue leaves that thread", () => {
    const shell = app();

    shell.moves.openNewSession();
    const screen = screenInFront(shell);

    shell.router.hold();
    screen.replace(started);
    screen.back();
    shell.router.drain();

    expect(shell.router.stack()).toEqual([TABS]);
  });

  test("it does not replace another new agent session opened meanwhile", () => {
    const shell = app();

    shell.moves.openNewSession();
    const first = screenInFront(shell);

    first.back();
    shell.moves.openNewSession("w2");
    const second = screenInFront(shell);

    first.replace(started);

    expect(shell.router.stack()).toEqual([TABS, { screen: "newSession", workspaceId: "w2" }]);

    second.replace({ ...other, rise: true });

    expect(shell.router.stack()).toEqual([TABS, { ...other, rise: true }]);
  });

  test("nor a thread opened over the tabs meanwhile", () => {
    const shell = app();

    shell.moves.openNewSession();
    const screen = screenInFront(shell);

    screen.back();
    shell.moves.push(other);
    screen.replace(started);

    expect(shell.router.stack()).toEqual([TABS, other]);
  });

  test("Back with nothing under the screen is not sent, so a late start still opens its thread", () => {
    const shell = app();
    const screen = screenInFront(shell);

    screen.back();
    screen.replace(started);

    expect(shell.router.stack()).toEqual([started]);
  });
});

describe("a new agent session that starts while its screen is moving or covered", () => {
  const started: Route = { ...thread, rise: true };

  const opened = () => {
    const shell = app();

    shell.moves.openNewSession();

    return { ...shell, screen: screenInFront(shell) };
  };

  test("a swipe back that finishes: the tabs stay, and the late thread never lands (ENG-1678)", () => {
    const { router, screen } = opened();
    const swipe = router.swipeBack();

    screen.replace(started);
    expect(router.stack()).toEqual([TABS, newSession]);
    swipe.finish();

    expect(router.stack()).toEqual([TABS]);
    expect(router.unhandled()).toEqual([]);
  });

  test("a swipe back that is let go: the thread takes the screen's place, once (ENG-1678)", () => {
    const { router, screen } = opened();
    const swipe = router.swipeBack();

    screen.replace(started);
    expect(router.stack()).toEqual([TABS, newSession]);
    const before = router.commits().length;

    swipe.cancel();

    expect(router.stack()).toEqual([TABS, started]);
    expect(router.commits()).toHaveLength(before + 1);
  });

  test("a swipe back let go before the Host answers holds nothing up", () => {
    const { router, screen } = opened();

    router.swipeBack().cancel();
    screen.replace(started);

    expect(router.stack()).toEqual([TABS, started]);
  });

  /** Ways back to the screen from another card over it. */
  const RETURNS: Array<{ by: string; back: (shell: ReturnType<typeof opened>) => void }> = [
    { by: "Back", back: ({ moves }) => moves.back() },
    { by: "a swipe back", back: ({ router }) => router.swipeBack().finish() },
  ];

  test.each(RETURNS)(
    "under another screen it waits, and $by to it opens the thread (ENG-1679)",
    ({ back }) => {
      const shell = opened();

      shell.moves.push(other);
      shell.screen.replace(started);
      expect(shell.router.stack()).toEqual([TABS, newSession, other]);

      back(shell);

      expect(shell.router.stack()).toEqual([TABS, started]);
    }
  );

  test("a swipe back to it that is let go keeps it waiting under the other screen", () => {
    const { router, moves, screen } = opened();

    moves.push(other);
    screen.replace(started);
    router.swipeBack().cancel();

    expect(router.stack()).toEqual([TABS, newSession, other]);

    moves.back();

    expect(router.stack()).toEqual([TABS, started]);
  });

  test("under a sheet it waits, and the sheet closing opens the thread (ENG-1679)", () => {
    const { router, screen } = opened();

    router.push(sheetHref("a", 1));
    const sheet = router.screen(router.topKey());

    screen.replace(started);
    expect(router.names()).toEqual(["(tabs)", "new-session", "sheet/[id] a"]);
    leaveScreen(sheet);

    expect(router.stack()).toEqual([TABS, started]);
  });

  test("a link that closes everything while it waits leaves only the link's thread", () => {
    const { router, moves, screen } = opened();

    moves.push(review);
    screen.replace(started);
    moves.openRoute(other);

    expect(router.stack()).toEqual([TABS, other]);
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

    if (route === "review" || route === "settings")
      expect(router.entered()).toEqual([[route], ["index"]]);
  });
});

describe("opening a request from the needs you sheet", () => {
  const sheetOver = (top: Route) => {
    const shell = app();
    const sheet = { open: true };

    if (top.screen !== "tabs") shell.moves.push(top);

    const exit: InboxExit = {
      close: () => {
        sheet.open = false;
      },
      show: (route) => shell.moves.show(shell.router.stack().at(-1) ?? TABS, route),
    };

    const open = (request: { readonly hostId: string; readonly sessionId: string }) =>
      openRequest(exit, request);

    /** What the sheet's long-press menu handed on to the app's own menu actions. */
    const ran: Array<MenuAction> = [];
    const onMenu = menuInSheet(exit, (action) => ran.push(action));

    return { ...shell, sheet, open, onMenu, ran };
  };

  /** The request's row in the sheet, for the thread `other`. */
  const row: SessionRow = {
    kind: "session",
    key: "h2/s2",
    hostId: "h2",
    hostName: "Tidepool",
    workspaceName: "polaris",
    session: session({ id: "s2", state: "needs-you" }),
    approval: null,
    replyPreview: null,
    since: 0,
    stale: false,
    connection: "connected",
  };

  const chosen = (id: string): MenuAction => {
    const item = sessionMenu(row)
      .flat()
      .find((candidate) => candidate.id === id);

    if (item === undefined) throw new Error(`the request's menu has no ${id}`);

    return item.action;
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

  test.each([other, { ...other, rise: true }])(
    "long-press, Open agent session over that same thread: the sheet closes, no second copy",
    (top) => {
      const { router, sheet, onMenu, ran } = sheetOver(top);

      onMenu(chosen("open-session"));

      expect(sheet.open).toBe(false);
      expect(router.stack()).toEqual([TABS, top]);
      expect(ran).toEqual([]);
    }
  );

  test("long-press, Open agent session from Sessions: the sheet closes and the thread opens", () => {
    const { router, sheet, onMenu } = sheetOver(TABS);

    onMenu(chosen("open-session"));

    expect(sheet.open).toBe(false);
    expect(router.stack()).toEqual([TABS, other]);
  });

  test("a menu choice that goes nowhere runs as anywhere, and the sheet stays", () => {
    const { router, sheet, onMenu, ran } = sheetOver(other);
    const copy = chosen("copy-id");

    onMenu(copy);

    expect(sheet.open).toBe(true);
    expect(ran).toEqual([copy]);
    expect(router.stack()).toEqual([TABS, other]);
  });
});

describe("a sheet that closes removes itself only (RV5)", () => {
  /** A sheet presented over `under`, and its screen's own close, as `SheetScreen` sends it. */
  const sheetOver = (under: Route, id = "a") => {
    const shell = app();

    if (under.screen !== "tabs") shell.moves.push(under);
    shell.router.push(sheetHref(id, 1));
    const port = shell.router.screen(shell.router.topKey());

    return { ...shell, leave: () => leaveScreen(port) };
  };

  test("sheet → thread: the thread pushed before the close lands stays on top", () => {
    const { router, moves, leave } = sheetOver(TABS);

    // Expo Router reduces its queue later: the push is queued before the sheet's close.
    router.hold();
    moves.push(other);
    leave();
    router.drain();

    expect(router.names()).toEqual(["(tabs)", "thread/[hostId]/[sessionId]"]);
    expect(router.stack()).toEqual([TABS, other]);
  });

  test("sheet → sheet: the next sheet presented before the close lands stays up", () => {
    const { router, leave } = sheetOver(thread);

    router.hold();
    router.push(sheetHref("b", 2));
    leave();
    router.drain();

    expect(router.names()).toEqual(["(tabs)", "thread/[hostId]/[sessionId]", "sheet/[id] b"]);
  });

  test("a close after the sheet was dragged away and a thread opened leaves the thread", () => {
    const { router, moves, leave } = sheetOver(TABS);

    router.back();
    moves.push(other);
    leave();

    expect(router.stack()).toEqual([TABS, other]);
    expect(router.unhandled()).toEqual([]);
  });

  test("on its own, the close returns to the screen under the sheet", () => {
    const { router, leave } = sheetOver(thread);

    leave();

    expect(router.stack()).toEqual([TABS, thread]);
  });
});

describe("a card first mounted in a sheet knows the screen under it (RV5)", () => {
  /** The focus `useNavigation` starts with in a card mounted inside the sheet. */
  const cardFocus = (router: ReturnType<typeof app>["router"]) => {
    const segments = ["sheet", "[id]"];
    const params = { id: "a", generation: "1" };
    const stack = router.rootStack();

    return focusOf(focusAt(segments, params, stack), segments, params, stack);
  };

  test("opening the thread under the sheet pushes no second copy", () => {
    const { router, moves } = app();

    moves.push(other);
    router.push(sheetHref("a", 1));
    const sheet = router.screen(router.topKey());
    const focus = cardFocus(router);

    expect(focus.top).toEqual(other);

    router.hold();
    openRequest(
      { close: () => leaveScreen(sheet), show: (route) => moves.show(focus.top, route) },
      { hostId: "h2", sessionId: "s2" }
    );
    router.drain();

    expect(router.stack()).toEqual([TABS, other]);
  });
});

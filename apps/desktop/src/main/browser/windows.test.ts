import { describe, expect, test } from "bun:test";
import {
  type BrowserAt,
  type BrowserBounds,
  BrowserTabOpener,
  type BrowserWindowView,
} from "../../shared/browserContract.ts";
import { ABOUT, fakeScreen, sid, wid } from "./screen.testing.ts";
import { windowTitle } from "./windows.ts";

const AREA: BrowserBounds = { x: 0, y: 84, width: 1280, height: 776 };

const S1: BrowserAt = { hostKey: "mac", sessionId: sid("s1") };

const S2: BrowserAt = { hostKey: "mac", sessionId: sid("s2") };

const PI: BrowserAt = { hostKey: "pi", sessionId: sid("s3") };

const W = wid("w1");

const setup = async (...sessions: ReadonlyArray<BrowserAt>) => {
  const screen = fakeScreen({ workspaceOf: async () => W });

  const open = (at: BrowserAt, url = "localhost:3000", opener: "User" | "Agent" = "User") =>
    screen.registry.openTab({ ...at, url, openedBy: BrowserTabOpener.cases[opener].make({}) });

  for (const at of sessions) await open(at);

  return {
    ...screen,
    openTab: open,
    show: (at: BrowserAt, surface: "output" | "window" = "output") =>
      screen.registry.show(at.hostKey, at.sessionId, AREA, surface),
    tabs: (at: BrowserAt) =>
      screen.registry.sessionTabs(at.hostKey, at.sessionId).tabs.map((tab) => tab.tabId),
  };
};

describe("popping out", () => {
  test("every tab's view moves to the session's window, and back when it is brought back", async () => {
    const s = await setup(S1);

    await s.openTab(S1, "localhost:3001");
    s.popOut(S1, W);

    const win = s.windowOf(S1);

    expect(s.tabs(S1).map((id) => s.views.get(id)?.on)).toEqual([win, win]);

    s.registry.bringBack(S1);
    expect(s.tabs(S1).map((id) => s.views.get(id)?.on)).toEqual([s.main, s.main]);
    expect(s.open()).toEqual([s.main]);
  });

  test("a popped-out Browser and another session's in Output are on screen at once, both claimed", async () => {
    const s = await setup(S1, S2);

    s.popOut(S1, W);
    s.show(S1, "window");
    s.show(S2);

    expect(s.drawn(s.windowOf(S1))).toEqual(s.tabs(S1));
    expect(s.drawn(s.main)).toEqual(s.tabs(S2));
    expect(s.claims.size).toBe(2);
  });

  test("popping out again focuses the one window", async () => {
    const s = await setup(S1);

    s.popOut(S1, W);
    s.popOut(S1, W);
    expect(s.open()).toHaveLength(2);
    expect(s.windowOf(S1)?.focused).toBe(1);
  });

  test("a tab an agent opens while it is out is drawn in its window, whatever Output asks", async () => {
    const s = await setup(S1);

    s.popOut(S1, W);
    s.show(S1, "window");
    // The pane in Output hadn't unmounted yet.
    s.show(S1);
    const tab = await s.openTab(S1, "localhost:5173", "Agent");

    expect(s.drawn(s.windowOf(S1))).toEqual([tab.tabId]);
    expect(s.drawn(s.main)).toEqual([]);
  });
});

describe("the claim follows the window", () => {
  test("minimized, its Browser isn't shown on the Host; restored, it is again", async () => {
    const s = await setup(S1);

    s.popOut(S1, W);
    expect(s.claims.size).toBe(1);
    s.eventsOf(S1)?.visible(false);
    expect(s.claims.size).toBe(0);
    s.eventsOf(S1)?.visible(true);
    expect(s.claims.size).toBe(1);
    s.userCloses(S1);
    expect(s.claims.size).toBe(0);
  });
});

describe("how it ends", () => {
  type Screen = Awaited<ReturnType<typeof setup>>;

  test.each<[string, (s: Screen) => void]>([
    ["the user closes the window", (s) => s.userCloses(S1)],
    ["the window's renderer crashes", (s) => s.eventsOf(S1)?.crashed()],
    ["it is brought back", (s) => s.registry.bringBack(S1)],
    ["the main window closes, or the app quits", (s) => s.registry.bringBackWhere(() => true)],
    ["its Host is removed", (s) => s.registry.bringBackWhere((at) => at.hostKey === "mac")],
  ])("%s: no window is left, no tab closes, and Output can draw it", async (_, end) => {
    const s = await setup(S1);
    const before = s.tabs(S1);

    s.popOut(S1, W);
    s.show(S1, "window");
    end(s);

    for (const event of s.late.splice(0)) event();

    expect(s.open()).toEqual([s.main]);
    expect(s.tabs(S1)).toEqual(before);
    s.show(S1);
    expect(s.drawn(s.main)).toEqual(before);
  });

  test("a removed Host's windows go and another Host's stay", async () => {
    const s = await setup(S1, PI);

    s.popOut(S1, W);
    s.popOut(PI, W);
    s.registry.bringBackWhere((at) => at.hostKey === "pi");
    expect(s.open()).toEqual([s.main, ...[s.windowOf(S1)].filter((win) => win !== null)]);
    expect(s.windowOf(PI)).toBeNull();
  });

  test("an archived session's window closes with its tabs", async () => {
    const s = await setup(S1);

    s.popOut(S1, W);
    s.registry.forget("mac", [S1.sessionId]);
    expect(s.open()).toEqual([s.main]);
    expect(s.views.size).toBe(0);
    expect(s.claims.size).toBe(0);
  });

  test("a closed window's late event leaves the next one alone", async () => {
    const s = await setup(S1);

    s.popOut(S1, W);
    s.registry.bringBack(S1);
    s.popOut(S1, W);

    for (const event of s.late.splice(0)) event();
    expect(s.windowOf(S1)?.alive).toBe(true);
    expect(s.tabs(S1).map((id) => s.views.get(id)?.on)).toEqual([s.windowOf(S1)]);
  });

  test("its page reloading takes the page off screen until it lays out again; the window stays", async () => {
    const s = await setup(S1);

    s.popOut(S1, W);
    s.show(S1, "window");
    s.eventsOf(S1)?.loading();
    expect(s.drawn(s.windowOf(S1))).toEqual([]);
    s.show(S1, "window");
    expect(s.drawn(s.windowOf(S1))).toEqual(s.tabs(S1));
  });

  test("the main window's page reloading leaves a popped-out Browser on screen", async () => {
    const s = await setup(S1, S2);

    s.popOut(S1, W);
    s.show(S1, "window");
    s.show(S2);
    s.registry.outputGone();
    expect(s.drawn(s.main)).toEqual([]);
    expect(s.drawn(s.windowOf(S1))).toEqual(s.tabs(S1));
  });

  test("a restart finds every Browser in Output", async () => {
    let kept: Parameters<NonNullable<Parameters<typeof fakeScreen>[0]["save"]>>[0] = [];

    const first = fakeScreen({
      workspaceOf: async () => W,
      save: (sessions) => {
        kept = sessions;
      },
    });

    await first.registry.openTab({
      ...S1,
      url: "localhost:3000",
      openedBy: BrowserTabOpener.cases.User.make({}),
    });
    first.popOut(S1, W);

    const second = fakeScreen({ workspaceOf: async () => W, kept });

    second.registry.show("mac", S1.sessionId, AREA);
    expect(second.open()).toEqual([second.main]);
    expect(second.drawn(second.main)).toHaveLength(1);
  });
});

describe("what a window is told", () => {
  test("the main window hears which sessions are out, on each change", async () => {
    const s = await setup(S1);
    const heard: Array<ReadonlyArray<BrowserAt>> = [];

    s.registry.subscribeWindows((windows) => heard.push(windows));
    s.popOut(S1, W);
    s.userCloses(S1);
    expect(heard).toEqual([[], [S1], []]);
  });

  test("its title follows the active page and the session's name", async () => {
    const s = await setup(S1);
    const [tabId] = s.tabs(S1);

    s.popOut(S1, W);
    expect(s.windowOf(S1)?.title).toBe("localhost:3000/ — Fix the login form");

    if (tabId !== undefined) s.registry.tabChanged(tabId, { title: "Sign in" });

    expect(s.windowOf(S1)?.title).toBe("Sign in — Fix the login form");
    s.native.describe(S1, { ...ABOUT, sessionTitle: "Login" });
    expect(s.windowOf(S1)?.title).toBe("Sign in — Login");
  });

  test("a window with no page is named for its session", () => {
    expect(windowTitle(null, "Login")).toBe("Login");
    expect(windowTitle({ title: null, url: "about:blank" }, "Login")).toBe("Login");
  });

  test("each press of a bar key reaches the window's page", async () => {
    const s = await setup(S1);
    const heard: Array<BrowserWindowView["barKey"]> = [];

    s.popOut(S1, W);
    s.native.subscribe(S1, (view) => heard.push(view.barKey));
    s.native.press(S1, "address");
    s.native.press(S1, "address");
    expect(heard).toEqual([null, { press: 1, key: "address" }, { press: 2, key: "address" }]);
  });
});

import "../../test/dom.testing.ts";
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  BrowserTab,
  BrowserTabEvent,
  type BrowserTabId,
  BrowserTabOpener,
} from "../../../shared/browserContract.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { bars } from "./bar.ts";
import { BrowserPane } from "./BrowserPane.tsx";
import { useBrowserFeed } from "./feed.ts";
import { setBrowsersOut } from "./out.ts";
import { clearBrowserUi } from "./state.ts";

// SAFETY: test ids.
const A = "tab-a" as BrowserTabId;

// SAFETY: test ids.
const B = "tab-b" as BrowserTabId;

// SAFETY: test ids.
const C = "tab-c" as BrowserTabId;

let fake: FakeBridge;

let sessions = 0;

let sessionId: SessionId;

/** Pick requests held open until the test ends them, as main holds them until a click. */
let picks: Array<() => void> = [];

/** Navigations held open until the test answers them: true is main's ok, false its refusal. */
const navigations: Array<(ok: boolean) => void> = [];

beforeEach(() => {
  fake = installFakeBridge();
  picks = [];
  setBrowsersOut([]);
  // SAFETY: a fresh test session per test, so the module stores start clean.
  sessionId = `s-${++sessions}` as SessionId;
  fake.answer(
    "browser.pick",
    () => new Promise((resolve) => picks.push(() => resolve({ ok: true, value: null })))
  );
});

afterEach(async () => {
  await act(async () => {
    for (const end of picks) end();
  });
  cleanup();
  bars.clear();
  clearBrowserUi();
  setBrowsersOut(null);
  standInBridge(null);
});

const tab = (tabId: BrowserTabId, url: string, agentDriving = false) =>
  new BrowserTab({
    tabId,
    sessionId,
    url,
    title: null,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    hostAddress: false,
    agentDriving,
    openedBy: BrowserTabOpener.cases.User.make({}),
  });

const Pane = () => {
  useBrowserFeed("mac", sessionId, () => undefined);

  return (
    <BrowserPane
      hostKey="mac"
      // SAFETY: test id.
      workspaceId={"ws" as WorkspaceId}
      sessionId={sessionId}
      harness={null}
      sessionTitle="Fix the login form"
      hostLabel="Vega Studio"
      onPicked={() => undefined}
    />
  );
};

/** main's tab events, as the `browser.tabs` feed delivers them. */
const main = async (...events: ReadonlyArray<BrowserTabEvent>) => {
  const feed = fake.feeds("browser.tabs").at(-1);

  await act(async () => feed?.listener.items?.(events));
};

const render0 = async () => {
  await act(async () => {
    render(
      <TooltipProvider>
        <Pane />
      </TooltipProvider>
    );
  });
};

const mount = async () => {
  await render0();
  await main(
    BrowserTabEvent.cases.Snapshot.make({
      tabs: [tab(A, "https://a.example/"), tab(B, "https://b.example/")],
      activeTabId: A,
    })
  );
};

const url = () => screen.getByTestId<HTMLInputElement>("browser-url");

const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

describe("the Browser tab's toolbar follows the tab it shows (01-4)", () => {
  test("DevTools are open per tab: another tab's button opens its own", async () => {
    await mount();
    await click("Open DevTools");
    await main(BrowserTabEvent.cases.Activated.make({ tabId: B }));

    expect(screen.queryByRole("button", { name: "Close DevTools" })).toBeNull();
    await click("Open DevTools");
    expect(fake.sent("browser.devtools").map((d) => [d.tabId, d.open])).toEqual([
      [A, true],
      [B, true],
    ]);
  });

  test("between a Closed and main's Activated, the strip shows without the empty state", async () => {
    await mount();
    await act(async () => url().blur());
    await main(BrowserTabEvent.cases.Closed.make({ tabId: A }));

    expect(screen.queryByTestId("browser-empty")).toBeNull();
    expect(screen.getAllByTestId("browser-tab")).toHaveLength(1);
    expect(document.activeElement).not.toBe(url());
  });

  test("leaving a tab mid-pick ends its pick here too: coming back shows no pick", async () => {
    await mount();
    await click("Pick an element");
    expect(screen.queryByTestId("browser-picking")).not.toBeNull();

    // main ends A's pick as it shows B; its answer is still on the way back.
    await main(BrowserTabEvent.cases.Activated.make({ tabId: B }));
    await main(BrowserTabEvent.cases.Activated.make({ tabId: A }));

    expect(screen.queryByTestId("browser-picking")).toBeNull();
  });

  test("an agent taking the tab mid-pick ends the pick at once, and only its strip shows", async () => {
    await mount();
    await click("Pick an element");

    const {
      url: at,
      title,
      loading,
      canGoBack,
      canGoForward,
      hostAddress,
    } = tab(A, "https://a.example/");

    await main(
      BrowserTabEvent.cases.Changed.make({
        tabId: A,
        url: at,
        title,
        loading,
        canGoBack,
        canGoForward,
        hostAddress,
        agentDriving: true,
      })
    );

    expect(screen.queryByTestId("browser-picking")).toBeNull();
    expect(screen.queryByTestId("browser-driving")).not.toBeNull();
    expect(fake.sent("browser.cancelPick").map((p) => p.tabId)).toEqual([A]);
  });

  test("a refused address is marked only until the bar is left", async () => {
    fake.refuse("browser.navigate", { code: "Unknown", message: "Not an http(s) URL" });
    await mount();

    await act(async () => {
      url().focus();
      fireEvent.change(url(), { target: { value: "ftp://nope" } });
    });
    await act(async () => {
      fireEvent.keyDown(url(), { key: "Enter" });
    });
    expect(url().getAttribute("aria-invalid")).toBe("true");

    await act(async () => url().blur());
    expect(url().getAttribute("aria-invalid")).toBe("false");
  });

  test("text typed for a tab never navigates a tab an agent opened meanwhile", async () => {
    await mount();

    await act(async () => {
      url().focus();
      fireEvent.change(url(), { target: { value: "docs.example" } });
    });
    await main(
      BrowserTabEvent.cases.Opened.make({ tab: tab(C, "https://agent.example/"), byAgent: true })
    );
    await act(async () => {
      fireEvent.keyDown(url(), { key: "Enter" });
    });

    expect(fake.sent("browser.navigate").filter((n) => n.tabId === C)).toEqual([]);
  });

  test("an answer to a ↵ the bar was left before never marks the clean bar", async () => {
    fake.answer(
      "browser.navigate",
      () =>
        new Promise((resolve) =>
          navigations.push((ok) =>
            resolve(
              ok
                ? { ok: true, value: null }
                : { ok: false, error: { code: "Unknown", message: "No" } }
            )
          )
        )
    );
    await mount();

    await act(async () => {
      url().focus();
      fireEvent.change(url(), { target: { value: "ftp://nope" } });
    });
    await act(async () => {
      fireEvent.keyDown(url(), { key: "Enter" });
    });
    await act(async () => url().blur());
    await act(async () => navigations[0]?.(false));

    expect(url().getAttribute("aria-invalid")).toBe("false");
  });

  test("an older pick's late end in the same tab leaves the newer pick on", async () => {
    await mount();
    await click("Pick an element");
    await main(BrowserTabEvent.cases.Activated.make({ tabId: B }));
    await main(BrowserTabEvent.cases.Activated.make({ tabId: A }));
    await click("Pick an element");
    expect(fake.sent("browser.pick").map((p) => p.tabId)).toEqual([A, A]);

    // main answers the first pick only now, after the second began.
    await act(async () => picks[0]?.());

    expect(screen.queryByTestId("browser-picking")).not.toBeNull();
  });

  test("a pick main answers ends pick mode", async () => {
    await mount();
    await click("Pick an element");
    await act(async () => picks[0]?.());

    expect(screen.queryByTestId("browser-picking")).toBeNull();
  });

  test("Cancel ends pick mode at once and asks main once", async () => {
    await mount();
    await click("Pick an element");
    await click("Cancel esc");

    expect(screen.queryByTestId("browser-picking")).toBeNull();
    expect(fake.sent("browser.cancelPick").map((p) => p.tabId)).toEqual([A]);
  });

  test("the URL bar takes the focus when main's Snapshot says there are no tabs", async () => {
    await render0();
    expect(document.activeElement).not.toBe(url());

    await main(BrowserTabEvent.cases.Snapshot.make({ tabs: [], activeTabId: null }));

    expect(screen.queryByTestId("browser-empty")).not.toBeNull();
    expect(document.activeElement).toBe(url());
  });

  test("opening the first tab from the empty state hands the focus to the page", async () => {
    await render0();
    await main(BrowserTabEvent.cases.Snapshot.make({ tabs: [], activeTabId: null }));
    // main folds Opened before it answers the request, as its registry does.
    fake.answer("browser.openTab", () => {
      fake
        .feeds("browser.tabs")
        .at(-1)
        ?.listener.items?.([
          BrowserTabEvent.cases.Opened.make({ tab: tab(C, "https://c.example/"), byAgent: false }),
        ]);

      return { ok: true, value: tab(C, "https://c.example/") };
    });

    await act(async () => {
      fireEvent.change(url(), { target: { value: "c.example" } });
    });
    await act(async () => {
      fireEvent.keyDown(url(), { key: "Enter" });
    });

    expect(fake.sent("browser.openTab").map((o) => o.url)).toEqual(["c.example"]);
    expect(screen.getAllByTestId("browser-tab")).toHaveLength(1);
    expect(document.activeElement).not.toBe(url());
  });
});

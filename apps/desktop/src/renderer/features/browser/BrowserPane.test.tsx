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
import { BrowserPane } from "./BrowserPane.tsx";
import { useBrowserFeed } from "./feed.ts";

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

beforeEach(() => {
  fake = installFakeBridge();
  picks = [];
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
      hostLabel="Mac Studio"
      canAttach
    />
  );
};

/** main's tab events, as the `browser.tabs` feed delivers them. */
const main = async (...events: ReadonlyArray<BrowserTabEvent>) => {
  const feed = fake.feeds("browser.tabs").at(-1);

  await act(async () => feed?.listener.items?.(events));
};

const mount = async () => {
  await act(async () => {
    render(
      <TooltipProvider>
        <Pane />
      </TooltipProvider>
    );
  });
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
});

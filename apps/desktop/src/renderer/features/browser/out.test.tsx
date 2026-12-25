import "../../test/dom.testing.ts";
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { forEveryCombination } from "@polaris/view-state/testing";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  BrowserTab,
  BrowserTabEvent,
  type BrowserTabId,
  BrowserTabOpener,
  type BrowserWindowView,
} from "../../../shared/browserContract.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { DEFAULT_APPEARANCE } from "../settings/store.ts";
import { standInBridge } from "../bridge.ts";
import { bars } from "./bar.ts";
import { BrowserPane } from "./BrowserPane.tsx";
import { browserKey, useBrowserFeed } from "./feed.ts";
import { openBrowserLink } from "./links.ts";
import { placeOf, setBrowsersOut } from "./out.ts";
import { clearBrowserUi } from "./state.ts";
import { WindowRoot } from "./window/BrowserWindow.tsx";

// SAFETY: test ids.
const S = "s-out" as SessionId;

// SAFETY: test ids.
const W = "ws" as WorkspaceId;

const AT = { hostKey: "mac", sessionId: S };

const ABOUT = {
  sessionTitle: "Fix the login form",
  harness: null,
  hostLabel: "Vega Studio",
  canAttach: true,
};

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  bars.clear();
  clearBrowserUi();
  setBrowsersOut(null);
  standInBridge(null);
});

const tab = new BrowserTab({
  // SAFETY: test id.
  tabId: "tab-a" as BrowserTabId,
  sessionId: S,
  url: "https://a.example/",
  title: "Sign in",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  hostAddress: false,
  agentDriving: false,
  openedBy: BrowserTabOpener.cases.User.make({}),
});

const snapshot = BrowserTabEvent.cases.Snapshot.make({ tabs: [tab], activeTabId: tab.tabId });

const Output = ({ onAgentOpened }: { readonly onAgentOpened?: () => void }) => {
  useBrowserFeed("mac", S, onAgentOpened ?? (() => undefined));

  return (
    <TooltipProvider>
      <BrowserPane
        {...AT}
        workspaceId={W}
        harness={null}
        sessionTitle={ABOUT.sessionTitle}
        hostLabel={ABOUT.hostLabel}
        onPicked={() => undefined}
      />
    </TooltipProvider>
  );
};

const tabs = async (...events: ReadonlyArray<BrowserTabEvent>) => {
  const feed = fake.feeds("browser.tabs").at(-1);

  await act(async () => feed?.listener.items?.(events));
};

test("a session's Browser is where main says, and nowhere until it has said", () => {
  const key = browserKey("mac", S);

  forEveryCombination(
    { out: [null, new Set<string>(), new Set([key]), new Set(["mac\u0000other"])] },
    ({ out }) => {
      const wanted = out === null ? "NotReady" : out.has(key) ? "Out" : "Here";

      expect(String(placeOf(out, key)._tag)).toBe(wanted);
    }
  );
});

describe("in Output", () => {
  test("Pop out names the session, so its window can be titled", async () => {
    setBrowsersOut([]);
    render(<Output />);
    await tabs(snapshot);
    await act(async () => fireEvent.click(screen.getByLabelText("Pop out")));
    expect(fake.sent("browser.popOut")).toEqual([{ ...AT, workspaceId: W, about: ABOUT }]);
  });

  test("while it is out, Output says so and lays no page out; both ways back ask main", async () => {
    setBrowsersOut([AT]);
    render(<Output />);
    await tabs(snapshot);
    screen.getByText("This session's browser is in its own window");
    expect(fake.sent("browser.show")).toEqual([]);

    await act(async () => fireEvent.click(screen.getByText("Show window")));
    await act(async () => fireEvent.click(screen.getByText("Bring back")));
    expect(fake.sent("browser.popOut")).toHaveLength(1);
    expect(fake.sent("browser.bringBack")).toEqual([AT]);
  });

  test.each([
    ["in Output", [], 1],
    ["in its window", [AT], 0],
  ] as const)(
    "%s: an agent's tab and a link bring Output's Browser forward %#",
    async (_, out, forward) => {
      let agent = 0;
      let link = 0;

      setBrowsersOut(out);
      render(<Output onAgentOpened={() => agent++} />);
      await tabs(BrowserTabEvent.cases.Opened.make({ tab, byAgent: true }));
      fake.answer("browser.openTab", async () => ({ ok: true, value: tab }));
      await openBrowserLink({ ...AT, workspaceId: W }, "http://localhost:3000/", () => link++);
      expect([agent, link]).toEqual([forward, forward]);
    }
  );
});

describe("in its own window", () => {
  const view: BrowserWindowView = {
    ...AT,
    workspaceId: W,
    about: ABOUT,
    appearance: DEFAULT_APPEARANCE,
    barKey: null,
  };

  const told = async (next: BrowserWindowView) => {
    const feed = fake.feeds("browser.window").at(-1);

    await act(async () => feed?.listener.items?.([next]));
  };

  const mount = async () => {
    render(<WindowRoot />);
    await told(view);
    await tabs(snapshot);
  };

  test("it shows the session's name, its tabs and the way back", async () => {
    await mount();
    screen.getByText("Fix the login form");
    screen.getByText("Sign in");
    await act(async () => fireEvent.click(screen.getByLabelText("Bring back to Output")));
    expect(fake.sent("browser.bringBack")).toEqual([AT]);
  });

  test("the address key takes the keyboard to the URL bar, each time; the new tab key opens a blank bar", async () => {
    await mount();
    const url = () => screen.getByTestId<HTMLInputElement>("browser-url");

    for (const press of [1, 2]) {
      url().blur();
      await told({ ...view, barKey: { press, key: "address" } });
      expect(document.activeElement).toBe(url());
    }

    await told({ ...view, barKey: { press: 3, key: "newTab" } });
    expect(url().value).toBe("");
  });

  test("a Host that can't stage attachments has no Pick", async () => {
    render(<WindowRoot />);
    await told({ ...view, about: { ...ABOUT, canAttach: false } });
    await tabs(snapshot);
    expect(screen.queryByTestId("browser-pick")).toBeNull();
  });
});

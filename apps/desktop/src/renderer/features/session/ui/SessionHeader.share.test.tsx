/** 14-6: the header's title and menu are the owner's: on your own Host only, once known. */
import "../../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { SharedWithMeView } from "../../../../shared/sharingContract.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { HOSTS } from "../../needs-you/preview/fixtures.ts";
import { forgetSharedView, resetSharedSessions } from "../../sharing/data/feeds.ts";
import { SessionHeader } from "./SessionHeader.tsx";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  forgetSharedView();
});

afterEach(() => {
  cleanup();
  forgetSharedView();
  resetSharedSessions();
  standInBridge(null);
});

const header = (hostKey: string) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts: HOSTS }));
  const session = { ...asPlain(sessionFixture), state: "idle" as const };

  const { container } = render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionHeader
          hostKey={hostKey}
          session={session}
          harness={null}
          turnNumber={null}
          canFork
          onFork={() => undefined}
        />
      </TooltipProvider>
    </AppProvider>
  );

  return within(container);
};

const listed = (hostKey: string): SharedWithMeView => ({
  invites: [],
  accounts: [{ id: "a1", login: "hubot" }],
  sessions: [
    {
      accountId: "a1",
      hostKey,
      sessionId: sessionFixture.id,
      title: "Proof session",
      owner: { login: "octocat", name: "The Octocat", avatar: null },
      hostName: "Studio",
      role: "contributor",
      selfPersonId: "p-hubot",
      hostOffline: false,
      ended: false,
    },
  ],
});

const renamable = (page: ReturnType<typeof header>) =>
  page.getByTestId("session-title").title.includes("Click to rename");

test("your own session's header offers its menu and rename", () => {
  const page = header("local");

  expect(page.queryByTestId("session-menu")).not.toBeNull();
  expect(renamable(page)).toBe(true);
});

test("a session on a Host that isn't yours offers neither, before the feeds answer", () => {
  const page = header("shared-xyz");

  expect(page.queryByTestId("session-menu")).toBeNull();
  expect(renamable(page)).toBe(false);
});

test("a session the feed lists as shared with you offers neither", () => {
  const page = header("shared-abc");
  const [feed] = bridge.feeds("sharing.withMe");

  act(() => feed?.listener.items?.([listed("shared-abc")]));

  expect(page.getByTestId("share-role").textContent).toBe("Contributor");
  expect(page.queryByTestId("session-menu")).toBeNull();
  expect(renamable(page)).toBe(false);
});

/** 14-6: the session header shows Share only on your own Host, and a Teammate's role from one feed. */
import "../../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../../app/slots.tsx";
import { SessionId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { SharedWithMeView } from "../../../../shared/sharingContract.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { HOSTS } from "../../needs-you/preview/fixtures.ts";
import { forgetSharedView, refreshSharedSessions, resetSharedSessions } from "../data/feeds.ts";
import { closeShareSheet, HeaderShare, useHeaderShare } from "./HeaderShare.tsx";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  forgetSharedView();
});

afterEach(() => {
  cleanup();
  forgetSharedView();
  resetSharedSessions();
  closeShareSheet();
  standInBridge(null);
});

const page = () => within(document.body);

const Header = ({ hostKey }: { readonly hostKey: string }) => (
  <HeaderShare
    hostKey={hostKey}
    sessionId={SessionId.make("s1")}
    workspaceId="w1"
    title="Fix"
    view={useHeaderShare(hostKey, "s1")}
  />
);

const header = (hostKey: string, hosts: AppState["hosts"] = HOSTS) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts }));

  render(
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
        <Header hostKey={hostKey} />
      </TooltipProvider>
    </AppProvider>
  );

  return store;
};

const withMe = (hostKey: string): SharedWithMeView => ({
  invites: [],
  accounts: [{ id: "a1", login: "hubot" }],
  sessions: [
    {
      accountId: "a1",
      hostKey,
      sessionId: "s1",
      title: "Fix",
      owner: { login: "octocat", name: "The Octocat", avatar: null },
      hostName: "Vega Studio",
      role: "commenter",
      selfPersonId: "p-hubot",
      hostOffline: false,
      ended: false,
    },
  ],
});

test("a Teammate's header shows their role as soon as the app's feed lists the session", () => {
  header("shared-abc");
  const [first] = bridge.feeds("sharing.withMe");

  act(() => first?.listener.items?.([withMe("shared-abc")]));

  expect(page().getByTestId("share-role").textContent).toBe("Commenter");
  expect(page().queryByTestId("share-session")).toBeNull();
});

test("a session on a Host that isn't yours never offers Share, before the feeds answer too", () => {
  header("shared-xyz");

  expect(page().queryByTestId("share-session")).toBeNull();
});

test("your own session offers Share", () => {
  header("local");

  expect(page().getByTestId("share-session")).not.toBeNull();
});

/** One of your Hosts, connected at `epoch`. */
const mine = (key: string, epoch: number): AppState["hosts"] => {
  const [local] = HOSTS;

  if (local === undefined) throw new Error("HOSTS has the local Host");

  return [{ ...local, key, status: { ...local.status, epoch } }];
};

/** Whether the header watches who has the session open: only while it is shared. */
const watchingPresence = () => bridge.feeds("sharing.presence").some((f) => !f.closed());

const held = () => {
  const replies: Array<(ids: ReadonlyArray<string>) => void> = [];

  bridge.answer(
    "sharing.sharedSessions",
    () =>
      new Promise((resolve) => {
        replies.push((ids) => resolve({ ok: true, value: [...ids] }));
      })
  );

  return replies;
};

test("a reconnect whose shared-sessions read fails drops the last connection's shares", async () => {
  bridge.answerOk("sharing.sharedSessions", ["s1"]);
  const store = header("mine-epoch", mine("mine-epoch", 1));

  await act(async () => undefined);
  expect(watchingPresence()).toBe(true);

  bridge.refuse("sharing.sharedSessions", { code: "Unavailable", message: "Host away" });
  act(() => store.setState({ hosts: mine("mine-epoch", 2) }));
  await act(async () => undefined);

  expect(watchingPresence()).toBe(false);
});

test("of two overlapping shared-sessions reads, the later one's answer stands", async () => {
  const replies = held();

  header("mine-order", mine("mine-order", 1));
  // A revoke reads again while the connection's own read is still out.
  const again = refreshSharedSessions("mine-order");

  await act(async () => {
    replies[1]?.([]);
    await again;
  });
  await act(async () => replies[0]?.(["s1"]));

  expect(watchingPresence()).toBe(false);
});

test("a later read that finds the session shared stands, at the connection it was read on", async () => {
  const replies = held();

  header("mine-shared", mine("mine-shared", 1));
  const again = refreshSharedSessions("mine-shared");

  await act(async () => {
    replies[1]?.(["s1"]);
    await again;
  });
  await act(async () => replies[0]?.([]));

  expect(watchingPresence()).toBe(true);
  // Read at this connection already: nothing asks a third time.
  expect(bridge.sent("sharing.sharedSessions")).toHaveLength(2);
});

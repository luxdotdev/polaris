/** 14-8: an Invite's Open and Decline run one at a time, and Open never steals the selection later. */
import "../../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../../app/slots.tsx";
import { dismissToast, Toaster, TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { Result } from "../../../../shared/api.ts";
import type { InviteView, SharedWithMeView } from "../../../../shared/sharingContract.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { APPROVAL, HOSTS, MODELS } from "../../needs-you/preview/fixtures.ts";
import { forgetSharedView } from "../data/feeds.ts";
import { clearInvites, OPEN_WAIT_MS } from "./invite.ts";
import { SharedWithYou } from "./SharedWithYou.tsx";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  forgetSharedView();
});

afterEach(() => {
  // First: left on, fake timers stop every later file in the run.
  jest.useRealTimers();
  cleanup();
  forgetSharedView();
  standInBridge(null);
  clearInvites();

  // Sonner keeps toasts across files: none of ours may greet the next file.
  dismissToast();
});

const page = () => within(document.body);

const INVITE: InviteView = {
  accountId: "a1",
  inviteId: "i1",
  owner: { login: "octocat", name: "The Octocat", avatar: null },
  title: "Fix the login redirect",
  hostName: "Studio",
  role: "contributor",
  expiresAt: "2026-12-31T00:00:00Z",
  commitEmail: "hubot@example.com",
};

const feed = (invites: ReadonlyArray<InviteView>): SharedWithMeView => ({
  invites,
  accounts: [{ id: "a1", login: "hubot" }],
  sessions: [],
});

const mount = (first: SharedWithMeView = feed([INVITE])) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: HOSTS,
    hostModels: MODELS,
  }));

  const navigation = createNavigation({ app: store, storage: null });

  render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation,
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SharedWithYou />
        <Toaster />
      </TooltipProvider>
    </AppProvider>
  );

  const push = (view: SharedWithMeView) =>
    act(() => {
      for (const f of bridge.feeds("sharing.withMe")) f.listener.items([view]);
    });

  push(first);

  return { store, navigation, push };
};

const held = <A,>(method: "sharing.invite.accept" | "sharing.invite.decline") => {
  const replies: Array<(result: Result<A>) => void> = [];

  // SAFETY: each test answers with the method's own output.
  bridge.answer(method, () => new Promise((resolve) => replies.push(resolve as never)));

  return replies;
};

test("while a Decline is out, Open sends nothing, and a refused Decline says so", async () => {
  const replies = held<null>("sharing.invite.decline");

  mount();
  fireEvent.click(page().getByRole("button", { name: "Decline" }));
  fireEvent.click(page().getByRole("button", { name: "Open" }));

  expect(bridge.sent("sharing.invite.accept")).toEqual([]);
  await act(async () => replies[0]?.({ ok: false, error: { code: "Unavailable", message: "" } }));

  expect(page().getByTestId("share-invite-failure").textContent).toContain("Couldn't decline");
});

test("an accepted Invite whose Host lists after the user moved on doesn't take the selection", async () => {
  const replies = held<{ hostKey: string; sessionId: string }>("sharing.invite.accept");
  const { store, navigation, push } = mount();

  fireEvent.click(page().getByRole("button", { name: "Open" }));
  await act(async () =>
    replies[0]?.({ ok: true, value: { hostKey: "shared-octo", sessionId: "s9" } })
  );
  // Accepted: the Invite leaves the feed, and the user opens one of their own sessions.
  push(feed([]));
  act(() => navigation.actions.selectSession(APPROVAL));
  const [local] = HOSTS;

  if (local === undefined) throw new Error("HOSTS has the local Host");
  act(() => store.setState({ sharedHosts: [{ ...local, key: "shared-octo" }] }));

  expect(navigation.store.getState().shared).toBeNull();
  expect(navigation.current().sessionId).toBe(APPROVAL.sessionId);
});

test("an accepted Invite opens its session once its Host lists, when the user stayed put", async () => {
  const replies = held<{ hostKey: string; sessionId: string }>("sharing.invite.accept");
  const { store, navigation } = mount();

  fireEvent.click(page().getByRole("button", { name: "Open" }));
  await act(async () =>
    replies[0]?.({ ok: true, value: { hostKey: "shared-octo", sessionId: "s9" } })
  );
  const [local] = HOSTS;

  if (local === undefined) throw new Error("HOSTS has the local Host");
  act(() => store.setState({ sharedHosts: [{ ...local, key: "shared-octo" }] }));

  const shared = navigation.store.getState().shared;

  expect([shared?.hostKey, String(shared?.sessionId)]).toEqual(["shared-octo", "s9"]);
});

const accepted = async (
  replies: Array<(result: Result<{ hostKey: string; sessionId: string }>) => void>
) => {
  fireEvent.click(page().getByRole("button", { name: "Open" }));
  await act(async () =>
    replies[0]?.({ ok: true, value: { hostKey: "shared-octo", sessionId: "s9" } })
  );
};

const listShared = (store: ReturnType<typeof mount>["store"]) => {
  const [local] = HOSTS;

  if (local === undefined) throw new Error("HOSTS has the local Host");
  act(() => store.setState({ sharedHosts: [{ ...local, key: "shared-octo" }] }));
};

test("an accepted Invite whose Host never lists says so, after its card is gone", async () => {
  jest.useFakeTimers();
  const replies = held<{ hostKey: string; sessionId: string }>("sharing.invite.accept");
  const { push } = mount();

  await accepted(replies);
  push(feed([]));
  await act(async () => {
    jest.advanceTimersByTime(OPEN_WAIT_MS);
  });
  // Sonner adds a toast on its next tick.
  act(() => {
    jest.advanceTimersByTime(1);
  });
  jest.useRealTimers();

  expect(page().queryByTestId("share-invite")).toBeNull();
  expect(await page().findByText(/The Octocat's host isn't connected yet/)).not.toBeNull();
});

test("moving away and back before the Host lists never takes the selection", async () => {
  const replies = held<{ hostKey: string; sessionId: string }>("sharing.invite.accept");
  const { store, navigation, push } = mount();
  const where = navigation.store.getState();

  await accepted(replies);
  push(feed([]));
  act(() => navigation.actions.selectSession(APPROVAL));
  // Back where Open was pressed, before the Host lists.
  act(() => navigation.store.setState(where, true));
  listShared(store);

  expect(navigation.store.getState().shared).toBeNull();
});

test("with nothing shared, Shared with you shows nothing and keeps no clock", () => {
  const interval = spyOn(globalThis, "setInterval");

  try {
    mount({ invites: [], accounts: [], sessions: [] });

    expect(page().queryByTestId("shared-with-you")).toBeNull();
    expect(interval).not.toHaveBeenCalled();
  } finally {
    interval.mockRestore();
  }
});

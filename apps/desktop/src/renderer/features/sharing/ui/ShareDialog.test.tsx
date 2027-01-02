/** 14-7: the share sheet invites once per press, to the person shown, as the account shown. */
import "../../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../../app/slots.tsx";
import { SessionId, ShareId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type {
  PolarisAccountsView,
  PolarisAccountView,
} from "../../../../shared/accountsContract.ts";
import type { Result } from "../../../../shared/api.ts";
import type { ShareView } from "../../../../shared/sharingContract.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { wellAround } from "../../../test/wells.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { HOSTS } from "../../needs-you/preview/fixtures.ts";
import { refreshSharedSessions, resetSharedSessions } from "../data/feeds.ts";
import { ShareDialog } from "./ShareDialog.tsx";
import { shareActions } from "./shareActions.ts";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  bridge.answerOk("sharing.list", []);
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  shareActions.clear();
  resetSharedSessions();
});

const page = () => within(document.body);

const account = (id: string, login: string): PolarisAccountView => ({
  id,
  server: "https://accounts.example",
  serverLabel: "Polaris Cloud",
  isPolarisCloud: true,
  login,
  name: null,
  avatar: null,
  commitEmail: `${login}@example.com`,
  commitEmails: [],
  signedInAt: 0,
  signedOutAt: null,
});

const accounts = (list: ReadonlyArray<PolarisAccountView>): PolarisAccountsView => ({
  storageAvailable: true,
  accounts: list,
  workspaces: {},
  signIn: null,
  failure: null,
});

const DAY = 86_400_000;

const share = (id: string, login: string): ShareView => ({
  id,
  person: { login, name: null, avatar: null },
  role: "contributor",
  createdAt: new Date(Date.now() - DAY).toISOString(),
  expiresAt: new Date(Date.now() + 30 * DAY).toISOString(),
  revokedAt: null,
  live: true,
  log: [],
});

const sheet = (open = true, hosts = HOSTS) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts }));

  const view = (shown: boolean) => (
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
        <ShareDialog
          open={shown}
          onClose={() => undefined}
          hostKey="local"
          sessionId={SessionId.make("s1")}
          workspaceId="w1"
          title="Fix the login redirect"
        />
      </TooltipProvider>
    </AppProvider>
  );

  const rendered = render(view(open));

  return { rerender: (shown: boolean) => rendered.rerender(view(shown)) };
};

const signIn = (list: ReadonlyArray<PolarisAccountView>) =>
  act(() => {
    for (const feed of bridge.feeds("accounts")) feed.listener.items([accounts(list)]);
  });

const settle = () => act(async () => undefined);

/** `sharing.share` held until the test answers it. */
const heldShares = () => {
  const replies: Array<(result: Result<ShareView>) => void> = [];

  bridge.answer("sharing.share", () => new Promise((resolve) => replies.push(resolve)));

  return replies;
};

const handle = () => {
  const field = page().getByLabelText("GitHub handle");

  if (!(field instanceof HTMLInputElement)) throw new Error("the handle field is an input");

  return field;
};

test("a signed-in user waiting for the accounts feed is never asked to sign in", () => {
  sheet();

  expect(page().queryByTestId("share-sign-in")).toBeNull();
});

test("Share pressed twice and typing while it is out invite the person shown, once", async () => {
  const replies = heldShares();

  sheet();
  signIn([account("a1", "hubot")]);
  fireEvent.change(handle(), { target: { value: "@octocat" } });
  fireEvent.keyDown(handle(), { key: "Enter" });
  fireEvent.click(page().getByTestId("share-submit"));
  fireEvent.change(handle(), { target: { value: "@someone-else" } });

  expect(bridge.sent("sharing.share").map((s) => s.login)).toEqual(["octocat"]);
  expect(handle().value).toBe("@octocat");

  await act(async () => replies[0]?.({ ok: true, value: share("sh1", "octocat") }));

  expect(handle().value).toBe("");
});

test("a reply for a sheet that was closed never shows on the sheet opened again", async () => {
  const replies = heldShares();
  const { rerender } = sheet();

  signIn([account("a1", "hubot")]);
  fireEvent.change(handle(), { target: { value: "@octocat" } });
  fireEvent.click(page().getByTestId("share-submit"));
  rerender(false);
  rerender(true);
  signIn([account("a1", "hubot")]);
  await act(async () =>
    replies[0]?.({ ok: false, error: { code: "PersonNotFound", message: "" } })
  );

  expect(page().queryByTestId("share-refusal")).toBeNull();
});

test("when the account shown signs out, the sheet says so and shares as no other", async () => {
  sheet();
  signIn([account("a1", "hubot"), account("a2", "hubot-work")]);
  fireEvent.change(handle(), { target: { value: "@octocat" } });
  signIn([account("a2", "hubot-work"), { ...account("a1", "hubot"), signedOutAt: 1 }]);
  fireEvent.click(page().getByTestId("share-submit"));
  await settle();

  expect(bridge.sent("sharing.share")).toEqual([]);
  expect(page().getByTestId("share-account-gone").textContent).toContain("@hubot");
});

test("a failed read of who has access says so and can be retried", async () => {
  bridge.refuse("sharing.list", { code: "Unavailable", message: "Host away" });
  sheet();
  signIn([account("a1", "hubot")]);
  await settle();

  expect(page().getByTestId("share-access-failed")).not.toBeNull();
  bridge.answerOk("sharing.list", [share("sh1", "octocat")]);
  fireEvent.click(page().getByRole("button", { name: "Try again" }));
  await settle();

  expect(page().getAllByTestId("share-person")).toHaveLength(1);
});

/** The header read this Host's shared sessions once, so a change may read them again. */
const headerRead = async () => {
  bridge.answerOk("sharing.sharedSessions", ["s1"]);
  await refreshSharedSessions("local", 1);
};

test("a refused revoke keeps saying the person has access when the Host would refuse a re-read too", async () => {
  bridge.answerOk("sharing.list", [share("sh1", "octocat")]);
  bridge.refuse("sharing.revoke", { code: "Unavailable", message: "Host away" });
  await headerRead();
  sheet();
  signIn([account("a1", "hubot")]);
  await settle();
  bridge.refuse("sharing.list", { code: "Unavailable", message: "Host away" });
  fireEvent.click(page().getByRole("button", { name: "Revoke" }));
  await settle();

  expect(page().getByTestId("share-person-failed").textContent).toContain("still has access");
  expect(page().queryByTestId("share-access-failed")).toBeNull();
  expect(bridge.sent("sharing.list")).toHaveLength(1);
  expect(bridge.sent("sharing.sharedSessions")).toHaveLength(1);
});

test("a refused renew says so, and reads nothing again", async () => {
  bridge.answerOk("sharing.list", [share("sh1", "octocat")]);
  bridge.refuse("sharing.renew", { code: "Unavailable", message: "Host away" });
  await headerRead();
  sheet();
  signIn([account("a1", "hubot")]);
  await settle();
  fireEvent.click(page().getByRole("button", { name: "Renew" }));
  await settle();

  expect(page().getByTestId("share-person-failed").textContent).toContain("Couldn't renew");
  expect(bridge.sent("sharing.list")).toHaveLength(1);
  expect(bridge.sent("sharing.sharedSessions")).toHaveLength(1);
});

test("a revoke the Host takes reads who has access, and which sessions are shared, again", async () => {
  bridge.answerOk("sharing.list", [share("sh1", "octocat")]);
  bridge.answerOk("sharing.revoke", share("sh1", "octocat"));
  await headerRead();
  sheet();
  signIn([account("a1", "hubot")]);
  await settle();
  bridge.answerOk("sharing.list", []);
  fireEvent.click(page().getByRole("button", { name: "Revoke" }));
  await settle();

  expect(bridge.sent("sharing.list")).toHaveLength(2);
  expect(bridge.sent("sharing.sharedSessions")).toHaveLength(2);
  expect(page().queryAllByTestId("share-person")).toHaveLength(0);
});

const roleOf = () => page().getByRole("combobox", { name: "Role of @octocat" });

/** Opens the person's role and picks `role`, as a keyboard does. */
const pickRole = async (role: string) => {
  fireEvent.keyDown(roleOf(), { key: "Enter" });
  await settle();
  fireEvent.keyDown(page().getByRole("option", { name: role }), { key: "Enter" });
  await settle();
};

test("choosing another role changes that Share in place and shows what the Host now holds (ENG-960)", async () => {
  bridge.answerOk("sharing.list", [share("sh1", "octocat")]);
  bridge.answerOk("sharing.setRole", { ...share("sh1", "octocat"), role: "commenter" });
  await headerRead();
  sheet();
  signIn([account("a1", "hubot")]);
  await settle();
  expect(roleOf().textContent).toContain("Contributor");
  bridge.answerOk("sharing.list", [{ ...share("sh1", "octocat"), role: "commenter" }]);
  await pickRole("Commenter");

  expect(bridge.sent("sharing.setRole")).toEqual([
    { hostKey: "local", shareId: ShareId.make("sh1"), role: "commenter" },
  ]);
  expect(roleOf().textContent).toContain("Commenter");
});

test("a refused role change says the role the person still has", async () => {
  bridge.answerOk("sharing.list", [share("sh1", "octocat")]);
  bridge.refuse("sharing.setRole", { code: "Unavailable", message: "Host away" });
  sheet();
  signIn([account("a1", "hubot")]);
  await settle();
  await pickRole("Commenter");

  expect(page().getByTestId("share-person-failed").textContent).toBe(
    "Couldn't change the role. @octocat is still a contributor."
  );
  expect(roleOf().textContent).toContain("Contributor");
});

test("a Host that can't change a role shows it as text", async () => {
  bridge.answerOk("sharing.list", [share("sh1", "octocat")]);
  sheet(
    true,
    HOSTS.map((h) => ({ ...h, status: { ...h.status, capabilities: [] } }))
  );
  signIn([account("a1", "hubot")]);
  await settle();

  expect(page().queryByRole("combobox", { name: "Role of @octocat" })).toBeNull();
  expect(page().getByTestId("share-person").textContent).toContain("contributor");
});

test("a refused invite says why, under the handle", async () => {
  bridge.refuse("sharing.share", { code: "PersonNotFound", message: "" });
  sheet();
  signIn([account("a1", "hubot")]);
  fireEvent.change(handle(), { target: { value: "@octocat" } });
  fireEvent.click(page().getByTestId("share-submit"));
  await settle();

  expect(page().getByTestId("share-refusal").textContent).toContain("@octocat");
});

test("the login warning's well is flat inside the bordered sheet (ENG-1316)", async () => {
  sheet();
  signIn([account("a1", "hubot")]);
  await settle();

  expect(wellAround(page().getByTestId("share-login-warning"))).toEqual({
    outlined: false,
    raised: true,
  });
});

import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { GitHubAccountsView, GitHubAccountView } from "../../../../shared/github.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { ACCOUNTS, EMPTY_LIST, HOSTS, MODELS } from "../preview/fixtures.ts";
import { pullsStore } from "../store.ts";
import { PullList } from "./PullList.tsx";

const account = (id: number, login: string, state: GitHubAccountView["state"] = "ok") => ({
  // SAFETY: the fixture's first account has every field; only id, login and state change.
  ...(ACCOUNTS.accounts[0] as GitHubAccountView),
  id,
  login,
  avatarUrl: "",
  state,
});

const accounts = (second: GitHubAccountView["state"]): GitHubAccountsView => ({
  ...ACCOUNTS,
  accounts: [account(1, "ada-dev"), account(2, "ada-work", second)],
});

const UNSUPPORTED = { code: "Unsupported", message: "not in this test" } as const;

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  // Every request the list makes: the risk lanes and the sessions' change counts.
  bridge.refuse("review.riskSummary", UNSUPPORTED);
  bridge.refuse("session.acceptPlan", UNSUPPORTED);
  pullsStore.setState({
    list: { ...EMPTY_LIST, updatedAt: Date.now() },
    accounts: accounts("ok"),
    dismissed: new Set(),
  });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  pullsStore.setState({ list: null, accounts: null, dismissed: new Set() });
});

const mount = (hostModels: AppState["hostModels"] = MODELS) => {
  const app = createStore<AppState>(() => ({ ...initialState, hosts: HOSTS, hostModels }));

  const connection: Connection = {
    store: app,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const value = {
    connection,
    navigation: createNavigation({ app, storage: null }),
    commands: createCommandRegistry({ platform: "mac" }),
  };

  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <AppProvider value={value}>
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );

  return render(<PullList onAddAccount={() => undefined} />, { wrapper });
};

const answeredEveryRequest = () => {
  const answered = new Set(["review.riskSummary", "session.acceptPlan"]);

  expect(bridge.methods().filter((m) => !answered.has(m))).toEqual([]);
};

test("an account picked and then signed out no longer filters the list", () => {
  mount();
  expect(screen.getByTestId("pulls-group-sessions")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /ada-work/ }));
  expect(screen.queryByTestId("pulls-group-sessions")).toBeNull();

  // ada-work's token is revoked: one signed-in account is left, so the filter goes.
  act(() => pullsStore.setState({ accounts: accounts("signed-out") }));

  expect(screen.queryByRole("group", { name: "Accounts" })).toBeNull();
  expect(screen.queryByTestId("pulls-empty")).toBeNull();
  expect(screen.getByTestId("pulls-group-sessions")).toBeTruthy();
  answeredEveryRequest();
});

test("an account with nothing open says so for that account and offers every account back", () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: /ada-work/ }));

  expect(screen.queryByTestId("pulls-empty")).toBeNull();
  const pane = screen.getByTestId("pulls-none-for-account");

  expect(pane.textContent).toContain("No open pull requests for ada-work");

  fireEvent.click(screen.getByRole("button", { name: "Show all accounts" }));
  expect(screen.getByTestId("pulls-group-sessions")).toBeTruthy();
  expect(screen.queryByTestId("pulls-none-for-account")).toBeNull();
  answeredEveryRequest();
});

const repo = (name: string, state: "blocked" | "not-found") => ({
  repo: name,
  state,
  accountId: null,
  login: null,
  permission: null,
  approvalUrl: null,
  ssoUrl: null,
  workspaces: [{ hostKey: "studio", workspaceId: "w-api" }],
});

test("an empty list still says which organization hasn't approved Polaris and which owner has no account", () => {
  pullsStore.setState({
    list: {
      ...EMPTY_LIST,
      repos: [repo("acme/api", "blocked"), repo("globex/web", "not-found")],
      error: "GitHub answered 502",
      errorKind: "github",
      updatedAt: Date.now(),
    },
  });
  // No Agent Sessions either: nothing at all is listed.
  mount({});

  const expectNotices = () => {
    const text = screen.getByTestId("pull-list").textContent ?? "";

    expect(text).toContain("acme hasn’t approved Polaris");
    expect(text).toContain("No GitHub account for globex");
    expect(text).toContain("GitHub answered 502");
  };

  expect(screen.getByTestId("pulls-empty")).toBeTruthy();
  expectNotices();

  // The same notices stay over "nothing open for this account".
  fireEvent.click(screen.getByRole("button", { name: /ada-work/ }));
  expect(screen.getByTestId("pulls-none-for-account")).toBeTruthy();
  expectNotices();
  answeredEveryRequest();
});

import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type {
  PolarisAccountsView,
  PolarisAccountView,
} from "../../../../shared/accountsContract.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { PolarisAccountsPage } from "./PolarisAccountsPage.tsx";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const DAY = 86_400_000;

const account = (id: string, login: string, extra: Partial<PolarisAccountView> = {}) => ({
  id,
  server: "https://auth.polaris.lux.dev",
  serverLabel: "Polaris Cloud",
  isPolarisCloud: true,
  login,
  name: null,
  avatar: null,
  commitEmail: `${login}@lux.dev`,
  commitEmails: [`${login}@lux.dev`, `${login}@users.noreply.github.com`],
  signedInAt: Date.now() - 12 * DAY,
  signedOutAt: null,
  ...extra,
});

const view = (extra: Partial<PolarisAccountsView> = {}): PolarisAccountsView => ({
  storageAvailable: true,
  accounts: [
    account("a1", "lucasdoell"),
    account("a2", "lucas-acme", {
      server: "https://auth.acme.dev",
      serverLabel: "auth.acme.dev",
      isPolarisCloud: false,
    }),
  ],
  workspaces: { "mac/w1": "a1" },
  signIn: null,
  failure: null,
  ...extra,
});

const mount = (accounts: PolarisAccountsView) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...hostView("mac"), label: "Vega Studio" }],
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <PolarisAccountsPage />
      </TooltipProvider>
    </AppProvider>
  );

  act(() => {
    fake.feeds("accounts")[0]?.listener.items([accounts]);
  });
};

test("each Account names its server: Polaris Cloud by name, one of your own by URL", () => {
  mount(view());
  const [cloud, own] = screen.getAllByTestId("polaris-account");

  expect(within(cloud ?? document.body).getByText("Polaris Cloud")).not.toBeNull();
  expect(within(cloud ?? document.body).getByText("auth.polaris.lux.dev")).not.toBeNull();
  expect(within(own ?? document.body).getByText("Own server")).not.toBeNull();
  expect(within(own ?? document.body).getByText("https://auth.acme.dev")).not.toBeNull();
  expect(screen.getByText("2 signed in on this Mac")).not.toBeNull();
});

test("Add account signs in to Polaris Cloud unless you give your own server", () => {
  mount(view());

  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
  });
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Sign in with GitHub" }));
  });
  act(() => {
    fireEvent.click(screen.getByRole("radio", { name: /Use your own server/ }));
  });

  const signIn = screen.getByRole("button", { name: "Sign in with GitHub" });

  expect(signIn.hasAttribute("disabled")).toBeTrue();
  act(() => {
    fireEvent.change(screen.getByLabelText("Account server URL"), {
      target: { value: " https://auth.acme.dev " },
    });
  });
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Use a code instead" }));
  });
  act(() => {
    fireEvent.click(signIn);
  });

  expect(fake.sent("accounts.signIn.start")).toEqual([{}, { server: "https://auth.acme.dev" }]);
  expect(fake.sent("accounts.signIn.device")).toEqual([{ server: "https://auth.acme.dev" }]);
});

test("a device code shows large with its sign-in page", () => {
  mount(
    view({
      signIn: {
        kind: "device",
        server: "https://auth.polaris.lux.dev",
        userCode: "WDJB-MJHT",
        verificationUri: "https://auth.polaris.lux.dev/device?user_code=WDJB-MJHT",
        expiresAt: Date.now() + 5 * 60_000,
        failure: null,
      },
    })
  );

  expect(screen.getByTestId("polaris-account-code").textContent).toBe("WDJB-MJHT");
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: /Open the sign-in page/ }));
  });
  expect(fake.sent("shell.openExternal")).toEqual([
    { url: "https://auth.polaris.lux.dev/device?user_code=WDJB-MJHT" },
  ]);
});

test("a signed-out Account offers Sign in again instead of its commit email", () => {
  mount(view({ accounts: [account("a1", "lucasdoell", { signedOutAt: Date.now() - 2 * DAY })] }));
  const [row] = screen.getAllByTestId("polaris-account");
  const scoped = within(row ?? document.body);

  expect(scoped.getByText(/Signed out · the server ended its session 2 days ago/)).not.toBeNull();
  expect(scoped.queryByLabelText("Commit email for @lucasdoell")).toBeNull();
  act(() => {
    fireEvent.click(scoped.getByRole("button", { name: "Sign in again" }));
  });
  expect(screen.getByTestId("add-polaris-account")).not.toBeNull();
});

test("with no Account, the page offers only Add account: no sharing per workspace", () => {
  mount(view({ accounts: [], workspaces: {} }));

  expect(screen.getByText("No Polaris account on this Mac yet")).not.toBeNull();
  expect(screen.queryByText("Sharing account per workspace")).toBeNull();
});

test("Add account closes once the new Account arrives", () => {
  mount(view());

  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
  });
  expect(screen.queryByTestId("add-polaris-account")).not.toBeNull();
  act(() => {
    fake
      .feeds("accounts")[0]
      ?.listener.items([view({ accounts: [...view().accounts, account("a3", "hubot")] })]);
  });
  expect(screen.queryByTestId("add-polaris-account")).toBeNull();
});

const push = (next: PolarisAccountsView) => {
  act(() => {
    fake.feeds("accounts")[0]?.listener.items([next]);
  });
};

const press = (name: string) => {
  act(() => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

const card = () => screen.queryByTestId("add-polaris-account");

const BROWSER = { kind: "browser", server: "https://auth.polaris.lux.dev" } as const;

const device = (failure: string | null, expiresAt = Date.now() + 5 * 60_000) =>
  ({
    kind: "device",
    server: "https://auth.polaris.lux.dev",
    userCode: "WDJB-MJHT",
    verificationUri: "https://auth.polaris.lux.dev/device?user_code=WDJB-MJHT",
    expiresAt,
    failure,
  }) as const;

const WAITING = "Waiting for GitHub in your browser. Come back here when it says you're signed in.";

test("13-4: waiting for the browser on Polaris Cloud is said once, not again under your own server", () => {
  mount(view());
  press("Add account");
  push(view({ signIn: BROWSER }));

  expect(screen.getAllByText(WAITING)).toHaveLength(1);
});

test("13-4: a failed sign-in says why once", () => {
  mount(view());
  press("Add account");
  push(
    view({ failure: { server: "https://auth.polaris.lux.dev", message: "The server said no" } })
  );

  expect(screen.getAllByText("Couldn't sign in: The server said no")).toHaveLength(1);
});

test("13-4: once a sign-in runs, its server can't be changed under it", () => {
  mount(view());
  press("Add account");
  push(view({ signIn: BROWSER }));
  act(() => {
    fireEvent.click(screen.getByRole("radio", { name: /Use your own server/ }));
  });

  expect(screen.getByRole("radio", { name: /Polaris Cloud/ }).getAttribute("aria-checked")).toBe(
    "true"
  );
  expect(screen.queryByLabelText("Account server URL")).toBeNull();
});

test("13-4: a code that failed can be tried again without cancelling the card", () => {
  mount(view({ signIn: device("The code expired") }));

  expect(screen.getByText("The code expired")).not.toBeNull();
  expect(screen.getByRole("button", { name: "Use a code instead" }).hasAttribute("disabled")).toBe(
    false
  );
  press("Use a code instead");
  // Main cancels the failed code before it starts the new one: the gap doesn't close the card.
  push(view());
  expect(card()).not.toBeNull();
  push(view({ signIn: device(null, Date.now() + 9 * 60_000) }));
  expect(card()).not.toBeNull();
  expect(fake.sent("accounts.signIn.device")).toEqual([{}]);
});

test("13-4: Sign in again closes Add account once the sign-in finishes, though no Account was added", () => {
  const signedOut = account("a1", "lucasdoell", { signedOutAt: Date.now() - 2 * DAY });

  mount(view({ accounts: [signedOut] }));
  press("Sign in again");
  press("Sign in with GitHub");
  push(view({ accounts: [signedOut], signIn: BROWSER }));
  push(view({ accounts: [account("a1", "lucasdoell")] }));

  expect(card()).toBeNull();
});

test("13-4: a sign-in that finishes closes the card even when another Account went in the same update", () => {
  mount(view());
  press("Add account");
  push(view({ signIn: BROWSER }));
  push(view({ accounts: [account("a1", "lucasdoell"), account("a3", "hubot")] }));

  expect(card()).toBeNull();
});

test("13-4: the device code is marked sensitive", () => {
  mount(view({ signIn: device(null) }));

  expect(screen.getByTestId("polaris-account-code").closest("[data-sensitive]")).not.toBeNull();
});

test("V-345: a sign-in found running on reopening shows its own server, and a new code starts there", () => {
  const OWN = "https://auth.example.test";

  // The page reopens from the feed: the card holds no choice of its own.
  mount(
    view({
      signIn: {
        ...device("The code expired"),
        server: OWN,
        verificationUri: `${OWN}/device?user_code=WDJB-MJHT`,
      },
    })
  );

  expect(
    screen.getByRole("radio", { name: /Use your own server/ }).getAttribute("aria-checked")
  ).toBe("true");
  expect(screen.getByRole("radio", { name: /Polaris Cloud/ }).getAttribute("aria-checked")).toBe(
    "false"
  );
  expect(screen.getByLabelText<HTMLInputElement>("Account server URL").value).toBe(OWN);

  press("Use a code instead");

  expect(fake.sent("accounts.signIn.device")).toEqual([{ server: OWN }]);
});

const checked = (name: RegExp) =>
  screen.getByRole("radio", { name }).getAttribute("aria-checked") === "true";

const address = () => screen.queryByLabelText<HTMLInputElement>("Account server URL")?.value;

test("V-345: after a failed sign-in to your own server, the card stays on it and signs in there", () => {
  const OWN = "https://auth.example.test";

  // Reopened while the browser sign-in ran, so the card holds no choice of its own.
  mount(view({ signIn: { kind: "browser", server: OWN } }));
  push(view({ failure: { server: OWN, message: "The server said no" } }));

  expect(checked(/Use your own server/)).toBeTrue();
  expect(address()).toBe(OWN);
  press("Sign in with GitHub");

  expect(fake.sent("accounts.signIn.start")).toEqual([{ server: OWN }]);
});

test("V-345: a sign-in that failed while the page was closed is retried on its own server", () => {
  const OWN = "https://auth.example.test";

  // The page never saw it run: only the failure is left in the feed.
  mount(view({ failure: { server: OWN, message: "The server said no" } }));
  press("Add account");

  expect(checked(/Use your own server/)).toBeTrue();
  expect(address()).toBe(OWN);
  press("Sign in with GitHub");

  expect(fake.sent("accounts.signIn.start")).toEqual([{ server: OWN }]);
});

test("V-345: after that failure the server can still be changed, here to Polaris Cloud", () => {
  const OWN = "https://auth.example.test";

  mount(view({ signIn: { kind: "browser", server: OWN } }));
  push(view({ failure: { server: OWN, message: "The server said no" } }));
  act(() => {
    fireEvent.click(screen.getByRole("radio", { name: /Polaris Cloud/ }));
  });
  // The feed repeats the failure with an unrelated change: the choice stands.
  push(
    view({
      accounts: [account("a1", "hubot")],
      failure: { server: OWN, message: "The server said no" },
    })
  );
  press("Sign in with GitHub");

  expect(fake.sent("accounts.signIn.start")).toEqual([{}]);
});

test("V-345: a refused restart on your own server is retried there, not on Polaris Cloud", async () => {
  const OWN = "https://auth.example.test";

  fake.refuse("accounts.signIn.device", { code: "AccountsError", message: "No keychain" });
  mount(view({ signIn: { ...device("The code expired"), server: OWN } }));
  press("Use a code instead");
  await settle();
  // Main cancelled the failed code before it refused, so the feed names no server now.
  push(view());

  expect(checked(/Use your own server/)).toBeTrue();
  press("Use a code instead");

  expect(fake.sent("accounts.signIn.device")).toEqual([{ server: OWN }, { server: OWN }]);
});

const enabled = (name: string) => !screen.getByRole("button", { name }).hasAttribute("disabled");

const settle = async () => {
  await act(async () => undefined);
};

test("RVX-3: a code that fails twice can be replaced twice, each restart ending on its new code", () => {
  mount(view({ signIn: device("The code expired") }));

  press("Use a code instead");
  push(view());
  push(view({ signIn: device(null, Date.now() + 9 * 60_000) }));
  push(view({ signIn: device("The code expired again", Date.now() + 9 * 60_000) }));

  expect(enabled("Use a code instead")).toBeTrue();
  press("Use a code instead");
  push(view());
  push(view({ signIn: device(null, Date.now() + 14 * 60_000) }));

  expect(card()).not.toBeNull();
  expect(fake.sent("accounts.signIn.device")).toEqual([{}, {}]);
  // Signing in on the newest code: it can't be replaced, only cancelled.
  expect(enabled("Use a code instead")).toBeFalse();
  expect(enabled("Cancel")).toBeTrue();
});

test("RVX-3: a refused restart gives the card its controls back and says why", async () => {
  fake.refuse("accounts.signIn.device", { code: "AccountsError", message: "No keychain" });
  mount(view({ signIn: device("The code expired") }));

  press("Use a code instead");
  await settle();
  push(view());

  expect(card()).not.toBeNull();
  expect(enabled("Use a code instead")).toBeTrue();
  expect(
    screen.getByRole("radio", { name: /Use your own server/ }).getAttribute("aria-disabled")
  ).toBe("false");
  expect(screen.getByText("Couldn't sign in: No keychain")).not.toBeNull();
});

test("RVX-3: a Cancel refused in a restart's gap keeps waiting for the new code, not a sign-in gone", async () => {
  fake.refuse("accounts.signIn.cancel", { code: "AccountsError", message: "Busy" });
  mount(view({ signIn: device("The code expired") }));

  press("Use a code instead");
  push(view());
  press("Cancel");
  await settle();
  // The feed changes again before the new code (another Account signed out): the card stays.
  push(view({ accounts: [account("a1", "lucasdoell")] }));

  expect(card()).not.toBeNull();
  push(view({ signIn: device(null, Date.now() + 9 * 60_000) }));
  expect(card()).not.toBeNull();
  expect(enabled("Use a code instead")).toBeFalse();
});

import "../../../test/dom.testing.ts";
import * as P from "@polaris/protocol";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  waitForElementToBeRemoved,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Schema } from "effect";
import { createStore } from "zustand/vanilla";
import type { IpcError, LanguageApi } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { trustDiscovered, trustStore } from "./store.ts";
import { TrustBanner } from "./TrustBanner.tsx";

const hostId = P.HostId.make("host-1");

const scope = (workspace: string) =>
  P.LanguageTrustScope.cases.Workspace.make({ hostId, workspaceId: P.WorkspaceId.make(workspace) });

type Decision = "undecided" | "trusted" | "declined";

const trust = (workspace: string, decision: Decision, revision = 3) =>
  P.LanguageTrust.make({
    scope: scope(workspace),
    revision,
    trusted: decision === "trusted",
    decision,
  });

interface Input {
  readonly hostKey?: string;
  readonly scope?: { readonly workspaceId: string };
  readonly trusted?: boolean;
}

interface Call {
  readonly method: string;
  readonly input: Input;
}

type Answer =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: IpcError };

/** A Language API that answers each method from `decisions`, the Daemon's record per Workspace. */
const fakeApi = (decisions: Record<string, Decision>, setAnswer?: () => Answer) => {
  const calls: Call[] = [];

  const answer = (method: string, input: Input): Answer => {
    if (method === "languages.identity.get")
      return { ok: true, value: { hostId, clientId: "c", connectionEpoch: 1 } };

    const id = input.scope?.workspaceId ?? "";

    if (method === "languages.trust.get")
      return { ok: true, value: trust(id, decisions[id] ?? "undecided") };

    if (method === "languages.trust.set") {
      if (setAnswer !== undefined) return setAnswer();
      decisions[id] = input.trusted === true ? "trusted" : "declined";

      return { ok: true, value: trust(id, decisions[id], 4) };
    }

    return { ok: false, error: { code: "unavailable", message: method } };
  };

  const api: LanguageApi = {
    request: async (method, input) => {
      // SAFETY: the banner only sends identity, trust.get and trust.set, whose fields Input names.
      const fields = input as Input;
      calls.push({ method, input: fields });

      // SAFETY: each answer has the shape its method returns over IPC.
      return answer(method, fields) as never;
    },
    subscribe: () => () => undefined,
  };

  return { api, calls };
};

const conflict: IpcError = {
  code: "language",
  message: "Trust revision changed",
  languageError: Schema.encodeSync(P.LanguageError)(
    new P.LanguageError({ reason: "conflict", message: "Trust revision changed", retryable: true })
  ),
};

const mount = (api: LanguageApi, workspace = "polaris") => {
  const state: AppState = {
    ...initialState,
    hosts: [{ ...hostView("local"), kind: "ssh", label: "Mac Studio" }],
    hostModels: { local: hostModel([{ id: "polaris" }, { id: "warehouse" }]) },
  };

  const store = createStore<AppState>(() => state);

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  return render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TrustBanner key={workspace} hostKey="local" workspaceId={workspace} api={api} />
    </AppProvider>
  );
};

const banner = (view: ReturnType<typeof render>) => view.queryByTestId("trust-banner");

beforeEach(() =>
  trustStore.setState({
    asks: {},
    files: {},
    settled: {},
    statuses: {},
    targets: {},
    trusts: {},
    workspaces: {},
    dismissed: {},
  })
);

afterEach(cleanup);

test("an undecided Workspace shows the banner with no file open, naming what Trust unlocks", async () => {
  const { api } = fakeApi({});
  const view = mount(api);

  await waitFor(() => expect(banner(view)).not.toBeNull());
  expect(banner(view)?.textContent).toContain(
    "Trust polaris? Language tooling would run its own code on Mac Studio: its TypeScript and plugins, formatters and build scripts. Nothing else needs trust."
  );
  expect(view.getAllByRole("button").map((b) => b.textContent)).toEqual(["Not now", "Trust"]);
});

test.each(["trusted", "declined"] as const)("a %s Workspace shows no banner", async (decision) => {
  const { api, calls } = fakeApi({ polaris: decision });
  const view = mount(api);

  await waitFor(() => expect(calls.some((c) => c.method === "languages.trust.get")).toBe(true));
  await act(async () => await Promise.resolve());
  expect(banner(view)).toBeNull();
});

test("Trust sets it on the Daemon at the read revision, then the banner goes", async () => {
  const decisions: Record<string, Decision> = {};
  const { api, calls } = fakeApi(decisions);
  const view = mount(api);

  await waitFor(() => expect(banner(view)).not.toBeNull());
  fireEvent.click(view.getByRole("button", { name: "Trust" }));

  // A failing expect on a live element prints the whole DOM, seconds per retry in a full run.
  await waitForElementToBeRemoved(() => banner(view));
  const set = calls.find((c) => c.method === "languages.trust.set");
  expect(set?.input).toMatchObject({ hostKey: "local", trusted: true, expectedRevision: 3 });
  expect(decisions.polaris).toBe("trusted");
});

test("Not now sends nothing and keeps the banner hidden for that Workspace only", async () => {
  const { api, calls } = fakeApi({});
  const first = mount(api);

  await waitFor(() => expect(banner(first)).not.toBeNull());
  fireEvent.click(first.getByRole("button", { name: "Not now" }));
  expect(banner(first)).toBeNull();
  expect(calls.filter((c) => c.method === "languages.trust.set")).toHaveLength(0);

  cleanup();
  const again = mount(api);
  await act(async () => await Promise.resolve());
  expect(banner(again)).toBeNull();

  cleanup();
  const other = mount(api, "warehouse");
  await waitFor(() => expect(banner(other)).not.toBeNull());
});

test("the card asking for the same Workspace hides the banner", async () => {
  const { api } = fakeApi({});
  const view = mount(api);

  await waitFor(() => expect(banner(view)).not.toBeNull());

  const checkout = P.LanguageCheckout.cases.Workspace.make({
    workspaceId: P.WorkspaceId.make("polaris"),
    path: "/code/polaris",
  });

  const request = P.LanguageTrustStatus.make({
    trust: trust("polaris", "undecided"),
    wouldRun: { typescriptVersion: "7.0.2", typescriptPath: null, native: true, plugins: [] },
    ask: true,
    provider: "bundled",
  });

  act(() =>
    trustDiscovered(
      { hostKey: "local", checkout, path: "/code/polaris/a.ts" },
      "local:/code/polaris/a.ts",
      P.LanguageDiscovery.make({
        checkout,
        projectRoot: "/code/polaris",
        providers: [],
        effectiveSettings: P.LanguageEffectiveSettings.make({
          revision: 0,
          formatOnSave: false,
          formatter: P.LanguageFormatterSelection.cases.None.make({}),
          providers: [],
          settings: {},
          origins: {},
        }),
        trust: request.trust,
        trustRequest: request,
      })
    )
  );

  expect(banner(view)).toBeNull();
});

test("a conflict says so on the banner and reads the Workspace again", async () => {
  const { api, calls } = fakeApi({}, () => ({ ok: false, error: conflict }));
  const view = mount(api);

  await waitFor(() => expect(banner(view)).not.toBeNull());
  fireEvent.click(view.getByRole("button", { name: "Trust" }));

  await waitFor(() =>
    expect(view.getByRole("alert").textContent).toContain(
      "Trust changed on Mac Studio meanwhile. Try again."
    )
  );
  expect(calls.filter((c) => c.method === "languages.trust.get")).toHaveLength(2);
});

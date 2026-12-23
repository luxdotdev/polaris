import "../../../test/dom.testing.ts";
import * as P from "@polaris/protocol";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { LanguageApi } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { trustStore } from "../../editor/trust/store.ts";
import { WorkspaceTrustCard } from "./WorkspacesPage.tsx";

type Decision = "undecided" | "trusted" | "declined";

const hostId = P.HostId.make("studio-id");

/** A Daemon's Trust records, per Workspace, behind the Language API. */
const fakeApi = (decisions: Record<string, Decision>) => {
  const revisions: Record<string, number> = {};
  const sets: Array<{ workspaceId: string; trusted: boolean; expectedRevision: number }> = [];

  const trust = (workspaceId: string) => {
    const decision = decisions[workspaceId] ?? "undecided";

    return P.LanguageTrust.make({
      scope: P.LanguageTrustScope.cases.Workspace.make({
        hostId,
        workspaceId: P.WorkspaceId.make(workspaceId),
      }),
      revision: revisions[workspaceId] ?? 1,
      trusted: decision === "trusted",
      decision,
    });
  };

  const api: LanguageApi = {
    request: async (method, input) => {
      if (method === "languages.identity.get")
        // SAFETY: the shape `languages.identity.get` returns over IPC.
        return { ok: true, value: { hostId, clientId: "c", connectionEpoch: 1 } } as never;

      // SAFETY: the card only sends Workspace scopes.
      const { scope } = input as { scope: { workspaceId: string } };

      if (method === "languages.trust.set") {
        // SAFETY: `languages.trust.set`'s input.
        const { trusted, expectedRevision } = input as {
          trusted: boolean;
          expectedRevision: number;
        };

        sets.push({ workspaceId: scope.workspaceId, trusted, expectedRevision });
        decisions[scope.workspaceId] = trusted ? "trusted" : "declined";
        revisions[scope.workspaceId] = expectedRevision + 1;
      }

      // SAFETY: get and set both answer with the Workspace's LanguageTrust.
      return { ok: true, value: trust(scope.workspaceId) } as never;
    },
    subscribe: () => () => undefined,
  };

  return { api, sets };
};

const mount = (api: LanguageApi, offline = false) => {
  const state: AppState = {
    ...initialState,
    hosts: [
      { ...hostView("studio"), label: "Vega Studio" },
      { ...hostView("vm", offline ? "offline" : "connected"), label: "Linux VM" },
    ],
    hostModels: {
      studio: hostModel([{ id: "polaris" }, { id: "attic", hidden: true }, { id: "site" }]),
      vm: hostModel([{ id: "warehouse" }]),
    },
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
      <WorkspaceTrustCard api={api} />
    </AppProvider>
  );
};

const row = (view: ReturnType<typeof render>, name: string) => {
  const found = view.getAllByTestId("workspace-trust").find((r) => r.textContent?.startsWith(name));

  if (found === undefined) throw new Error(`no row for ${name}`);

  return within(found);
};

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

afterEach(() => {
  cleanup();
  trustStore.setState(trustStore.getInitialState(), true);
});

test("lists each shown workspace with its host and Trust decision", async () => {
  const { api } = fakeApi({ polaris: "trusted", site: "declined" });
  const view = mount(api, true);

  await waitFor(() => expect(view.getByText("1 of 3 trusted")).not.toBeNull());

  const captions = view.getAllByTestId("workspace-trust").map((r) => r.textContent);

  expect(captions).toEqual([
    "polarisVega Studio · Trusted",
    "siteVega Studio · Not trusted",
    "warehouseLinux VM · isn't connected",
  ]);
  expect(row(view, "polaris").getByRole("switch").getAttribute("aria-checked")).toBe("true");
  expect(row(view, "warehouse").getByRole("switch").hasAttribute("disabled")).toBe(true);
});

test("an undecided workspace says the editor asks; its switch trusts it at the read revision", async () => {
  const { api, sets } = fakeApi({});
  const view = mount(api);

  await waitFor(() =>
    expect(view.getAllByText("Vega Studio · Not decided yet · the editor asks")).toHaveLength(2)
  );
  fireEvent.click(row(view, "site").getByRole("switch"));

  await waitFor(() => expect(row(view, "site").getByText("Vega Studio · Trusted")).not.toBeNull());
  expect(sets).toEqual([{ workspaceId: "site", trusted: true, expectedRevision: 1 }]);
});

test("turning Trust off records Not trusted", async () => {
  const { api, sets } = fakeApi({ polaris: "trusted" });
  const view = mount(api);

  await waitFor(() =>
    expect(row(view, "polaris").getByText("Vega Studio · Trusted")).not.toBeNull()
  );
  fireEvent.click(row(view, "polaris").getByRole("switch"));

  await waitFor(() =>
    expect(row(view, "polaris").getByText("Vega Studio · Not trusted")).not.toBeNull()
  );
  expect(sets).toEqual([{ workspaceId: "polaris", trusted: false, expectedRevision: 1 }]);
});

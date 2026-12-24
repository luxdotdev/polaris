import "../../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { DataSource, TurnId } from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import { Decisions } from "../../../commands.ts";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import type { DataApi, Snapshots } from "../data/api.ts";
import { DataLayer } from "../data/hooks.tsx";
import { dataTabsStore } from "../model/store.ts";
import type { DataTab } from "../model/tabs.ts";
import { fixtureDataApi } from "../preview/fixtureApi.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { drained } from "../../session/drain.testing.ts";
import { standInBridge } from "../../bridge.ts";
import {
  FIXTURE_ASKED_AFTER,
  FIXTURE_DATA_APPROVAL,
  FIXTURE_SESSIONS,
  FIXTURE_SOURCES,
  fixtureDataApproval,
} from "../preview/fixtures.ts";
import { DATA_AT, DATA_WORKSPACE_ID, dataHost, dataHostModel } from "../preview/scene.ts";
import { ConnectionBar } from "../ui/ConnectionBar.tsx";
import { clearDecisions } from "./decide.ts";
import { REVOKE_WITHDRAWS } from "./revokeWins.ts";
import { useSettleCoveredApprovals } from "./settle.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
  dataTabsStore.setState({ sessions: {}, shown: null });
  clearDecisions();
});

/** The connection bar on a source, with the backfill session waiting on analytics' approval. */
const mount = (sourceId: string, sources: ReadonlyArray<DataSource> = FIXTURE_SOURCES) => {
  const model = dataHostModel();
  const backfill = model.sessions.get(FIXTURE_SESSIONS.backfill.id);

  if (backfill === undefined) throw new Error("No backfill session in the scene");
  const sessions = new Map(model.sessions);

  sessions.set(backfill.session.id, { ...backfill, pendingApprovals: [FIXTURE_DATA_APPROVAL] });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [dataHost()],
    hostModels: { [DATA_AT.hostKey]: { ...model, sessions } },
  }));

  const active: DataTab = {
    kind: "sql",
    id: "q-1",
    sourceId,
    sql: "",
    params: [],
    title: "Query 1",
  };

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
        <DataLayer api={fixtureDataApi({ sources })}>
          <ConnectionBar
            at={DATA_AT}
            hostKey={DATA_AT.hostKey}
            workspaceId={DATA_WORKSPACE_ID}
            active={active}
          />
        </DataLayer>
      </TooltipProvider>
    </AppProvider>
  );
};

const openCard = async () => {
  const bar = await screen.findByTestId("data-connection-bar");

  act(() => {
    fireEvent.click(bar);
  });

  return screen.findByTestId("data-connection-card");
};

test("a source waiting on approval shows the agent's request in its connection card", async () => {
  mount("analytics");

  const card = await openCard();

  await waitFor(() => expect(card.textContent).toContain(FIXTURE_SESSIONS.backfill.title));
  // Open for an answer: its own Approve, not a settled line that says Approved.
  expect(within(card).queryByTestId("data-approval-approve")).not.toBeNull();
});

test("another source's card shows no approval", async () => {
  mount("app");

  const card = await openCard();

  expect(card.textContent).not.toContain(FIXTURE_SESSIONS.backfill.title);
  expect(within(card).queryByTestId("data-approval")).toBeNull();
});

/** The fixture's analytics source, changed as `change` says. */
/** Approved after the raised request, and before it (the list from before a revoke). */
const APPROVED_LATER = { access: "approved", approvedSequence: FIXTURE_ASKED_AFTER + 1 } as const;

const APPROVED_EARLIER = { access: "approved", approvedSequence: FIXTURE_ASKED_AFTER - 1 } as const;

const analytics = (change: Partial<typeof DataSource.Encoded>) =>
  FIXTURE_SOURCES.map((s) =>
    s.name === "analytics" ? new DataSource({ ...Schema.encodeSync(DataSource)(s), ...change }) : s
  );

test("a source renamed while its approval is pending still shows it, matched by target (F12)", async () => {
  mount("warehouse", analytics({ id: "src-warehouse", name: "warehouse" }));

  const card = await openCard();

  await waitFor(() => expect(card.textContent).toContain(FIXTURE_SESSIONS.backfill.title));
  // Open for an answer: its own Approve, not a settled line that says Approved.
  expect(within(card).queryByTestId("data-approval-approve")).not.toBeNull();
});

/** The fixture's api with a sources watch the test drives: `next` and `end` reach every subscriber. */
const drivenSources = () => {
  const subscribers = new Set<Snapshots<DataSource>>();

  const api: DataApi = {
    ...fixtureDataApi(),
    watchSources: (_at, on) => {
      subscribers.add(on);

      return () => void subscribers.delete(on);
    },
  };

  return {
    api,
    next: (sources: ReadonlyArray<DataSource>) =>
      act(async () => {
        for (const on of subscribers) on.next(sources);
      }),
    fail: () =>
      act(async () => {
        for (const on of subscribers)
          on.end?.({ code: "Unavailable", message: "the sources can't be read" });
      }),
  };
};

const Settler = () => {
  useSettleCoveredApprovals();

  return null;
};

/** The analytics card with the settler mounted, over `api`; the backfill session asks once `raise` runs. */
const mountDriven = (api: DataApi, host = dataHost()) => {
  const model = dataHostModel();

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [host],
    hostModels: { [DATA_AT.hostKey]: model },
  }));

  const active: DataTab = {
    kind: "sql",
    id: "q-1",
    sourceId: "analytics",
    sql: "",
    params: [],
    title: "Query 1",
  };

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
        <DataLayer api={api}>
          <Settler />
          <ConnectionBar
            at={DATA_AT}
            hostKey={DATA_AT.hostKey}
            workspaceId={DATA_WORKSPACE_ID}
            active={active}
          />
        </DataLayer>
      </TooltipProvider>
    </AppProvider>
  );

  /** The Host raises a new read of analytics on the backfill session. */
  const raise = (id: string) =>
    act(() =>
      store.setState((st) => {
        const sessions = new Map(model.sessions);
        const backfill = sessions.get(FIXTURE_SESSIONS.backfill.id);

        if (backfill === undefined) throw new Error("No backfill session in the scene");

        const request = fixtureDataApproval(
          FIXTURE_SESSIONS.backfill.id,
          TurnId.make("turn-9"),
          undefined,
          {
            id,
          }
        );

        sessions.set(backfill.session.id, { ...backfill, pendingApprovals: [request] });

        return { ...st, hostModels: { [DATA_AT.hostKey]: { ...model, sessions } } };
      })
    );

  return { raise };
};

const answers = (bridge: ReturnType<typeof installFakeBridge>) =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "RespondToApproval") ? [command.decision] : []
    );

const pause = () => act(drained);

test("a request whose source is approved while it waits settles itself, once, leaving no rule (F3)", async () => {
  const bridge = installFakeBridge();
  const sources = drivenSources();
  const { raise } = mountDriven(sources.api);

  await sources.next(analytics({ access: "needs-approval" }));
  raise("r-wait");
  const card = await openCard();

  await sources.next(analytics(APPROVED_LATER));

  await waitFor(() => expect(card.textContent).toContain("Approved. Agents can read it now."));
  expect(answers(bridge)).toEqual([Decisions.Allow({ remember: false })]);
});

test("a Host that doesn't withdraw on revoke gets no answer from the list: the card asks (ENG-1754)", async () => {
  const bridge = installFakeBridge();
  const sources = drivenSources();
  const { status, ...host } = dataHost();
  const capabilities = status.capabilities.filter((c) => c !== REVOKE_WITHDRAWS);
  const { raise } = mountDriven(sources.api, { ...host, status: { ...status, capabilities } });

  await sources.next(analytics({ access: "needs-approval" }));
  raise("r-old-host");
  await openCard();
  await sources.next(analytics(APPROVED_LATER));
  await pause();

  expect(answers(bridge)).toEqual([]);
  expect(screen.queryByTestId("data-approval-approve")).not.toBeNull();
});

describe("a list that says approved from before the request never answers it (V-387)", () => {
  test("revoked on the Host, a new request is left to the user until a fresh list says approved", async () => {
    const bridge = installFakeBridge();
    const sources = drivenSources();
    const { raise } = mountDriven(sources.api);

    await sources.next(analytics(APPROVED_EARLIER));
    await openCard();
    // Data's list still says approved: the revoke's snapshot hasn't arrived.
    raise("r-after-revoke");
    await pause();

    expect(answers(bridge)).toEqual([]);
    await sources.next(analytics({ access: "needs-approval" }));
    await pause();

    expect(answers(bridge)).toEqual([]);
    expect(screen.queryByTestId("data-approval-approve")).not.toBeNull();

    await sources.next(analytics(APPROVED_LATER));
    await pause();
    expect(answers(bridge)).toEqual([Decisions.Allow({ remember: false })]);
  });

  test("with the sources feed failed, no request or retry is answered from the kept list", async () => {
    const bridge = installFakeBridge();
    const sources = drivenSources();
    const { raise } = mountDriven(sources.api);

    await sources.next(analytics(APPROVED_EARLIER));
    await openCard();
    await sources.fail();
    raise("r-failed-feed");
    await sources.fail();
    await pause();
    raise("r-failed-feed-retry");
    await pause();

    expect(screen.queryByTestId("data-approval-approve")).not.toBeNull();
    expect(answers(bridge)).toEqual([]);
  });
});

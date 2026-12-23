/** 03-5: every view of Data reads the checkout's Data Sources list the same way, failures too. */
import type { DataSource } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, render, waitFor } from "@testing-library/react";
import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { drained } from "../../session/drain.testing.ts";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import type { DataApi, Snapshots } from "../data/api.ts";
import { DataLayer } from "../data/hooks.tsx";
import { openTable } from "../model/store.ts";
import { queueRun } from "../sql/state.ts";
import { type DataTab, tableTabId } from "../model/tabs.ts";
import { fixtureDataApi } from "../preview/fixtureApi.ts";
import { FIXTURE_SOURCES } from "../preview/fixtures.ts";
import { DATA_AT, dataHost, dataHostModel } from "../preview/scene.ts";
import { useDataLayout as installDataLayout, mountData, page } from "./data.testing.tsx";
import { NoTab } from "./DataMode.tsx";
import { SqlTabBody } from "./SqlTab.tsx";
import { TableTabBody } from "./TableTab.tsx";

// Not a hook: it installs the fake layout and the teardown for this file.
installDataLayout();

const FAILURE = { code: "Unavailable", message: "the checkout's data sources can't be read" };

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
      act(() => {
        for (const on of subscribers) on.next(sources);
      }),
    end: (error: typeof FAILURE | null) =>
      act(() => {
        for (const on of subscribers) on.end?.(error);
      }),
  };
};

const bar = () => page().queryByTestId("data-connection-bar");

/** `children` on a Host in `state`, connected unless said, over `api`. */
const mountWith = (
  api: DataApi,
  children: ReactNode,
  state: Parameters<typeof dataHost>[0] = "connected"
) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [dataHost(state)],
    hostModels: { [DATA_AT.hostKey]: dataHostModel() },
  }));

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
        <DataLayer api={api}>{children}</DataLayer>
      </TooltipProvider>
    </AppProvider>
  );
};

const SQL_TAB: Extract<DataTab, { kind: "sql" }> = {
  kind: "sql",
  id: "sql-sources-view",
  sourceId: "app",
  sql: "select 1",
  params: [],
  title: "Query 1",
};

describe("the sources watch fails before any list (03-5)", () => {
  test("the connection bar says the list couldn't be read, instead of vanishing", async () => {
    const sources = drivenSources();

    mountData(sources.api);
    act(() => openTable("app", { schema: "public", name: "invoices" }, DATA_AT));
    sources.end(FAILURE);

    await waitFor(() => expect(bar()?.dataset.failed).toBe(""));
    expect(bar()?.textContent).toContain("Couldn't load data sources");
  });

  test("the SQL tab's picker says so, and Run stays off", async () => {
    const sources = drivenSources();

    mountWith(sources.api, <SqlTabBody at={DATA_AT} tab={SQL_TAB} />);
    sources.end(FAILURE);

    await waitFor(() =>
      expect(page().getByTestId("data-sql-source").textContent).toContain(
        "Couldn't load data sources"
      )
    );
    expect(page().getByTestId("data-sql-run").hasAttribute("disabled")).toBe(true);
  });

  test("with no tab open, the empty state says why there's no New SQL tab", async () => {
    const sources = drivenSources();

    mountWith(sources.api, <NoTab at={DATA_AT} />);
    sources.end(FAILURE);

    await waitFor(() =>
      expect(page().getByTestId("data-no-tab").textContent).toContain("Couldn't load data sources")
    );
  });
});

const INVOICES_TAB: Extract<DataTab, { kind: "table" }> = {
  kind: "table",
  id: tableTabId("app", { schema: "public", name: "invoices" }),
  sourceId: "app",
  table: "invoices",
  ref: { schema: "public", name: "invoices" },
};

describe("a Table tab with no list to find its source in (03-5)", () => {
  test("when the list couldn't be read, it says so instead of loading rows forever", async () => {
    const sources = drivenSources();

    mountWith(sources.api, <TableTabBody at={DATA_AT} tab={INVOICES_TAB} />);
    sources.end(FAILURE);

    await waitFor(() =>
      expect(page().getByTestId("data-table-failed").textContent).toContain(FAILURE.message)
    );
    expect(page().queryByText("Loading rows…")).toBeNull();
  });

  test("with its Host offline, it says the Host is offline", async () => {
    mountWith(drivenSources().api, <TableTabBody at={DATA_AT} tab={INVOICES_TAB} />, "offline");

    await waitFor(() =>
      expect(page().getByTestId("data-table-failed").textContent).toContain("Host offline")
    );
  });
});

test("with its Host offline and no list read, the SQL tab's picker says so, never Looking (03-5)", async () => {
  mountWith(drivenSources().api, <SqlTabBody at={DATA_AT} tab={SQL_TAB} />, "offline");

  await waitFor(() =>
    expect(page().getByTestId("data-sql-source").textContent).toContain("Host offline")
  );
  expect(page().getByTestId("data-sql-source").textContent).not.toContain("Looking");
});

test("a queued re-run waits while the list is read, then runs on its source (03-5)", async () => {
  const sources = drivenSources();
  const sent: Array<unknown> = [];

  const api: DataApi = {
    ...sources.api,
    queryStream: (_at, input, on) => {
      sent.push(input);
      on.header({ queryId: `q-${sent.length}`, columns: [] });
      on.end({ returned: 0, truncated: false, elapsedMs: 1 });

      return () => undefined;
    },
  };

  const queued = { ...SQL_TAB, id: "sql-queued-while-looking" };

  queueRun(DATA_AT, queued.id);
  mountWith(api, <SqlTabBody at={DATA_AT} tab={queued} />);
  await act(() => drained());
  expect(sent).toEqual([]);
  sources.next(FIXTURE_SOURCES);

  await waitFor(() => expect(sent).toHaveLength(1));
});

describe("the sources watch fails after a list (03-5)", () => {
  test("the sidebar keeps the last list and says it couldn't be read again", async () => {
    const sources = drivenSources();

    mountData(sources.api);
    sources.next(FIXTURE_SOURCES);
    await waitFor(() => expect(page().getByText(`Data sources · ${FIXTURE_SOURCES.length}`)));

    sources.end(FAILURE);

    await waitFor(() =>
      expect(page().getByTestId("data-sources-failed").textContent).toContain(FAILURE.message)
    );
    expect(page().getByText(`Data sources · ${FIXTURE_SOURCES.length}`)).not.toBeNull();
  });

  test("the tab keeps its source from the last list", async () => {
    const sources = drivenSources();

    mountData(sources.api);
    act(() => openTable("app", { schema: "public", name: "invoices" }, DATA_AT));
    sources.next(FIXTURE_SOURCES);
    await waitFor(() => expect(bar()?.getAttribute("aria-label")).toBe("app connection"));

    sources.end(FAILURE);

    expect(bar()?.getAttribute("aria-label")).toBe("app connection");
  });
});

test("a watch that ends cleanly before any list reads as no sources, not looking forever (03-5)", async () => {
  const sources = drivenSources();

  mountData(sources.api);
  sources.end(null);

  await waitFor(() => expect(page().queryByTestId("data-no-sources")).not.toBeNull());
});

test("a Table tab never reads its table in a guessed engine while the list couldn't be read (03-5)", async () => {
  const sources = drivenSources();
  const described: Array<unknown> = [];

  const api: DataApi = {
    ...sources.api,
    describe: (at, input, options) => {
      described.push(input);

      return sources.api.describe(at, input, options);
    },
  };

  const tab: Extract<DataTab, { kind: "table" }> = {
    kind: "table",
    id: tableTabId("app", { schema: "public", name: "invoices" }),
    sourceId: "app",
    table: "invoices",
    ref: { schema: "public", name: "invoices" },
  };

  mountWith(api, <TableTabBody at={DATA_AT} tab={tab} />);
  sources.end(FAILURE);
  await waitFor(() => expect(page().queryByTestId("data-table-failed")).not.toBeNull());
  await act(() => drained());

  expect(described).toEqual([]);
});

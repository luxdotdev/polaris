/** 03-8: the drawer's session filter and its kicker, as the active tab changes and the log fails. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import { QueryLogEntry, SessionId, TurnId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import type { DataApi } from "../data/api.ts";
import { DataLayer } from "../data/hooks.tsx";
import type { DataTab } from "../model/tabs.ts";
import { fixtureDataApi } from "../preview/fixtureApi.ts";
import { FIXTURE_SESSIONS } from "../preview/fixtures.ts";
import { QueryLogDrawer } from "./QueryLogDrawer.tsx";

afterEach(cleanup);

const tableTab = (table: string): DataTab => ({
  kind: "table",
  id: `t-${table}`,
  sourceId: "app",
  table,
  ref: { schema: "public", name: table },
});

const entry = (id: string, sql: string, author: QueryLogEntry["author"]) =>
  new QueryLogEntry({
    id,
    checkout: "/ledger",
    source: { id: "src-app", name: "app" },
    sql,
    author,
    state: "completed",
    at: "2026-10-30T17:00:00Z",
  });

const AGENT = {
  kind: "agent" as const,
  sessionId: FIXTURE_SESSIONS.overdue.id,
  turn: TurnId.make("turn-12"),
};

const LOG = [
  entry("q1", "select total from invoices", AGENT),
  entry("q2", "select * from customers", { kind: "user" }),
];

let sessions = 0;

const mount = (api: DataApi, active: DataTab) => {
  const at = { hostKey: "local", sessionId: SessionId.make(`s-filter-${++sessions}`) };
  const store = createStore<AppState>(() => ({ ...initialState, density: "calm" }));

  const tree = (tab: DataTab) => (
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
          <QueryLogDrawer at={at} hostKey="local" workspaceId="w-ledger" active={tab} />
        </DataLayer>
      </TooltipProvider>
    </AppProvider>
  );

  const { rerender } = render(tree(active));

  return (tab: DataTab) => rerender(tree(tab));
};

const trigger = () => {
  const found = document.querySelector<HTMLElement>(
    '[data-testid="data-query-log"] [aria-haspopup="menu"]'
  );

  if (found === null) throw new Error("no session filter");

  return found;
};

const choose = async (label: RegExp) => {
  fireEvent.pointerDown(trigger(), { button: 0, ctrlKey: false, pointerType: "mouse" });

  const item = (await screen.findAllByRole("menuitem")).find((i) =>
    label.test(i.textContent ?? "")
  );

  if (item === undefined) throw new Error(`no menu item ${label}`);
  await act(async () => void fireEvent.click(item));
};

const drawer = () => screen.getByTestId("data-query-log").textContent ?? "";

test("traced: a session filter with no rows in the new scope reads as All sessions and filters nothing", async () => {
  const show = mount(fixtureDataApi({ queryLog: LOG }), tableTab("invoices"));

  await screen.findAllByTestId("data-query-log-row");
  await choose(/^(?!All sessions$)(?!You$)/);
  expect(screen.getAllByTestId("data-query-log-row")).toHaveLength(1);

  show(tableTab("customers"));
  expect(trigger().textContent).toContain("All sessions");
  expect(drawer()).not.toContain("No queries here yet");
  expect(drawer()).toContain("Query log · customers · 1");

  // Back on the table it queried, the session's filter still holds.
  show(tableTab("invoices"));
  expect(trigger().textContent).toContain("Untitled session");
  expect(screen.getAllByTestId("data-query-log-row")).toHaveLength(1);
});

test("a log that couldn't be read gives no count above its error", async () => {
  const api: DataApi = {
    ...fixtureDataApi(),
    watchQueryLog: (_at, on) => {
      const timer = setTimeout(
        () => on.end?.({ code: "E-DATA", message: "the log is gone", fix: "Try again." }),
        0
      );

      return () => clearTimeout(timer);
    },
  };

  mount(api, tableTab("invoices"));
  await screen.findByText(/Couldn't read the query log/);
  expect(drawer()).toContain("Query log · invoices");
  expect(drawer()).not.toMatch(/invoices · \d/);
});

/** 03-9: the SQL tab's editor, Format and Run belong to one tab, whatever switches or races. */
import "../../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../../app/slots.tsx";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { SessionId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { dataHost } from "../preview/scene.ts";
import { formats } from "./sql/format.ts";
import type { DataApi } from "../data/api.ts";
import { DataLayer } from "../data/hooks.tsx";
import type { DataTab } from "../model/tabs.ts";
import { fixtureDataApi } from "../preview/fixtureApi.ts";
import { queueRun, readSqlTab } from "../sql/state.ts";
import { SqlTabBody } from "./SqlTab.tsx";

afterEach(() => {
  cleanup();
  formats.clear();
});

const at = { hostKey: "local", sessionId: SessionId.make("s-sql-tabs") };

let next = 0;

type SqlTab = Extract<DataTab, { kind: "sql" }>;

const sqlTab = (sql: string, sourceId = "app"): SqlTab => ({
  kind: "sql",
  id: `sql-tabs-${++next}`,
  sourceId,
  sql,
  params: [],
  title: `Query ${next}`,
});

/** Mounts one tab's body; `show` switches the same body to another tab, as Data's panel does. */
const mount = (first: SqlTab, api: DataApi = fixtureDataApi()) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    density: "calm",
    hosts: [dataHost("connected")],
  }));

  const body = (tab: SqlTab) => (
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
          <SqlTabBody at={at} tab={tab} />
        </DataLayer>
      </TooltipProvider>
    </AppProvider>
  );

  const view = render(body(first));

  return {
    // The switched-to tab reads its schema: let that land inside act.
    show: async (tab: SqlTab) => {
      await act(async () => {
        view.rerender(body(tab));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    },
  };
};

const editor = () => {
  const content = document.querySelector(".cm-content");
  const found = content instanceof HTMLElement ? EditorView.findFromDOM(content) : null;

  if (found === null) throw new Error("no editor");

  return found;
};

const typeInEditor = (text: string) =>
  editor().dispatch({ changes: { from: 0, to: editor().state.doc.length, insert: text } });

const listed = () =>
  waitFor(() => expect(screen.getByTestId("data-sql-source").textContent).toContain("app"));

test("⌘Z in the second SQL tab never brings back the first tab's SQL (traced)", async () => {
  const a = sqlTab("select 1 from invoices");
  const b = sqlTab("select 2 from currencies");
  const { show } = mount(a);

  await listed();
  await show(b);
  act(() => void undo(editor()));

  expect(readSqlTab(at, b).text).toBe("select 2 from currencies");
});

test("Format's problem stays with the tab it was for", async () => {
  const a = sqlTab("select )");
  const b = sqlTab("select 2");
  const { show } = mount(a);

  await listed();
  // The formatter answers on its own time: let its answer land inside act.
  await act(async () => {
    fireEvent.click(screen.getByTestId("data-sql-format"));
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(screen.getByTestId("data-sql-run-bar").textContent).toContain("Couldn't format");
  // The problem holds the schema's place, so the schema's Reload goes with it.
  expect(screen.queryByTestId("data-sql-reload-schema")).toBeNull();
  await show(b);

  expect(screen.getByTestId("data-sql-run-bar").textContent).not.toContain("Couldn't format");
});

test("typing after a failed Format clears its problem", async () => {
  mount(sqlTab("select )"));

  await listed();
  await act(async () => {
    fireEvent.click(screen.getByTestId("data-sql-format"));
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(screen.getByTestId("data-sql-run-bar").textContent).toContain("Couldn't format");
  act(() => typeInEditor("select 1"));

  expect(screen.getByTestId("data-sql-run-bar").textContent).not.toContain("Couldn't format");
});

test("a tab switched to while Format runs never shows the first tab's problem", async () => {
  const a = sqlTab("select )");
  const b = sqlTab("select 2");
  const { show } = mount(a);

  await listed();
  fireEvent.click(screen.getByTestId("data-sql-format"));
  await show(b);
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

  expect(screen.getByTestId("data-sql-run-bar").textContent).not.toContain("Couldn't format");
});

test("typing while Format runs keeps what was typed", async () => {
  const a = sqlTab("select 1");

  mount(a);
  await listed();
  fireEvent.click(screen.getByTestId("data-sql-format"));
  act(() => typeInEditor("select 1, 2"));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

  expect(readSqlTab(at, a).text).toBe("select 1, 2");
});

test("a source that isn't listed: the picker names it, and no schema is read for it", async () => {
  const gone = sqlTab("select 1", "warehouse-old");

  mount(gone);
  await waitFor(() =>
    expect(screen.getByTestId("data-sql-source").textContent).toContain("warehouse-old")
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

  expect(screen.queryByTestId("data-sql-schema")).toBeNull();
  expect(screen.queryByTestId("data-sql-reload-schema")).toBeNull();
});

/** A Host that records every query stream it is sent. */
const recording = () => {
  const sent: Array<string> = [];
  const fixture = fixtureDataApi();
  const stream = fixture.queryStream;

  if (stream === undefined) throw new Error("the fixture streams queries");

  const api: DataApi = {
    ...fixture,
    queryStream: (atKey, input, on) => {
      sent.push(input.sql);

      return stream(atKey, input, on);
    },
  };

  return { api, sent };
};

// CodeMirror reads "Mod" from navigator.platform, not from the app's key platform.
const mac = /Mac/.test(navigator.platform);

test("⌘↵ on a source that isn't listed sends nothing, as Run's button says", async () => {
  const { api, sent } = recording();
  const gone = sqlTab("select 1", "warehouse-old");

  mount(gone, api);
  await waitFor(() =>
    expect(screen.getByTestId("data-sql-run").hasAttribute("disabled")).toBe(true)
  );
  const content = document.querySelector(".cm-content");

  if (content === null) throw new Error("no editor");
  fireEvent.keyDown(content, { key: "Enter", metaKey: mac, ctrlKey: !mac });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

  expect(sent).toEqual([]);
});

test("a queued re-run on a source that isn't listed is dropped, not sent", async () => {
  const { api, sent } = recording();
  const gone = sqlTab("select 1", "warehouse-old");

  queueRun(at, gone.id);
  mount(gone, api);
  await waitFor(() =>
    expect(screen.getByTestId("data-sql-source").textContent).toContain("warehouse-old")
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

  expect(sent).toEqual([]);
});

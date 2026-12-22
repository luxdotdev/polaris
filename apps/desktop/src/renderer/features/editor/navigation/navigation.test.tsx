import "../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { KEYMAP } from "../../../../shared/keymap.ts";
import type { LanguageQueries } from "../lsp/queries.ts";
import type { LanguageRow } from "../lsp/state.ts";
import { LANGUAGE_NAVIGATION, shortcutOf } from "./commands.ts";
import { navigationContributions } from "./contribute.ts";
import { editorPlaces } from "./places.ts";
import { editorStore } from "../runtime/store.ts";
import { RenameField } from "./RenameField.tsx";
import { runNavigation } from "./run.ts";
import { clearRenames } from "./rename.ts";
import { navigationStore, openRename, openSymbolSearch } from "./store.ts";
import { Command } from "@polaris/ui";
import { SymbolResults } from "./SymbolSearch.tsx";
import { setClientPlatform } from "../../../../shared/platform.ts";

// These tests read macOS labels ("⌘↵", "⌃Space").
beforeAll(() => setClientPlatform("darwin"));

afterAll(() => setClientPlatform(null));

// Another DOM test file may have unregistered happy-dom already.
beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

afterEach(() => {
  cleanup();
  clearRenames();
  navigationStore.setState({ rename: null, symbols: null });
});

const dom = () => within(document.body);

type Lookup = Pick<LanguageQueries, "lookup" | "navigate">;

const queries = (rows: readonly LanguageRow[], seen: string[] = []): Lookup => ({
  lookup: async (_key, command, query) => {
    seen.push(`${command}:${query}`);

    return [...rows];
  },
  navigate: async (_key, row) => void seen.push(`navigate:${row.label}`),
});

describe("language commands", () => {
  test("every feature the tools row had is a command, with VS Code's keys", () => {
    expect(LANGUAGE_NAVIGATION.map((c) => [c.title, shortcutOf(c)])).toEqual([
      ["Go to definition", "F12"],
      ["Go to declaration", ""],
      ["Go to type definition", ""],
      ["Go to implementation", ""],
      ["Find references", "⇧F12"],
      ["Show hover", ""],
      ["Go to symbol in file", "⇧⌘O"],
      ["Go to symbol in workspace…", "⌘T"],
      ["Rename symbol…", "F2"],
      ["Show problems", "⇧⌘M"],
      ["Show code actions", ""],
      ["Show completions", "⌃Space"],
      ["Show signature help", "⌃⇧Space"],
      ["Go to next problem", "F8"],
      ["Go to previous problem", "⇧F8"],
      ["Go back", "⌃-"],
      ["Go forward", "⌃⇧-"],
    ]);
  });

  test("no key clashes with the app's shortcuts", () => {
    // Shortcuts that live only in another mode (Data's ⌘T) don't reach the editor.
    const app = new Set(
      KEYMAP.filter((binding) => binding.when !== "mode.data").flatMap((binding) => binding.keys)
    );

    const accelerators = new Map([
      ["Mod-t", "CmdOrCtrl+T"],
      ["Mod-Shift-m", "CmdOrCtrl+Shift+M"],
      ["Mod-Shift-o", "CmdOrCtrl+Shift+O"],
      ["Ctrl--", "Ctrl+-"],
      ["F2", "F2"],
      ["Ctrl-Space", "Ctrl+Space"],
      ["Ctrl-Shift-Space", "Ctrl+Shift+Space"],
      ["F12", "F12"],
      ["Shift-F12", "Shift+F12"],
      ["F8", "F8"],
      ["Shift-F8", "Shift+F8"],
      ["Ctrl-Shift--", "Ctrl+Shift+-"],
    ]);

    for (const { key } of LANGUAGE_NAVIGATION) {
      if (key === undefined) continue;
      const accelerator = accelerators.get(key);

      if (accelerator === undefined) throw new Error(`add ${key} to this test's accelerators`);
      expect(app.has(accelerator)).toBe(false);
    }
  });

  test("palette contributions: file group, shortcuts as detail, follow-ups marked", () => {
    const rows = navigationContributions();

    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    expect(rows.find((row) => row.id === "editor.language.rename")?.palette).toMatchObject({
      group: "file",
      detail: "F2",
      followUp: true,
    });
    expect(rows.every((row) => JSON.stringify(row.when).includes("editor.file"))).toBe(true);
  });

  test("the field commands open their UI; the rest go to the queries", () => {
    const ran: string[] = [];

    const fake: Pick<LanguageQueries, "run"> = {
      run: async (_key, command) => void ran.push(command),
    };

    runNavigation("file", "problems", fake);
    runNavigation("file", "symbol-search", fake);
    expect(ran).toEqual(["problems"]);
    expect(navigationStore.getState().symbols).toBe("file");
  });
});

describe("the rename field", () => {
  const field = { key: "file", initial: "answer", left: 10, top: 10, bottom: 30 };

  test("↵ with one answer goes straight to edit acceptance and closes", async () => {
    const seen: string[] = [];
    const accepted: string[] = [];
    openRename(field);
    render(
      <RenameField
        queries={queries(
          [{ label: "Rename to renamed", detail: "", run: () => accepted.push("yes") }],
          seen
        )}
      />
    );
    const input = dom().getByLabelText("New name");

    expect(dom().getByDisplayValue("answer")).toBe(input);
    // happy-dom lacks `oninput`, so React watches the focused field's value on key events.
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "renamed" } });
    fireEvent.keyUp(input, { key: "d" });
    await act(async () => void fireEvent.keyDown(input, { key: "Enter" }));

    expect(seen).toEqual(["rename:renamed"]);
    expect(accepted).toEqual(["yes"]);
    expect(navigationStore.getState().rename).toBeNull();
  });

  test("no answer says so and stays open; esc closes", async () => {
    openRename(field);
    render(<RenameField queries={queries([])} />);
    const input = dom().getByLabelText("New name");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "other" } });
    fireEvent.keyUp(input, { key: "r" });
    await act(async () => void fireEvent.keyDown(input, { key: "Enter" }));

    expect(dom().getByRole("status").textContent).toBe(
      "Nothing to rename here. If the file just opened, try again in a moment."
    );
    fireEvent.keyDown(input, { key: "Escape" });
    expect(navigationStore.getState().rename).toBeNull();
  });
});

describe("the rename field while the language server answers (05-2)", () => {
  const field = { key: "file", initial: "answer", left: 10, top: 10, bottom: 30 };

  /** A lookup that answers only when the test says, counting asks and runs. */
  const pending = () => {
    const answers: Array<(rows: LanguageRow[]) => void> = [];
    const signals: AbortSignal[] = [];
    const ran: string[] = [];

    const lookup: Lookup["lookup"] = (_key, _command, query, signal) => {
      signals.push(signal);

      return new Promise((resolve) => answers.push(resolve));
    };

    const answer = async () => {
      for (const resolve of answers)
        resolve([{ label: "Rename", detail: "", run: () => void ran.push("run") }]);
      await act(async () => undefined);
    };

    return { queries: { lookup, navigate: async () => undefined }, answers, signals, ran, answer };
  };

  const typeAndSubmit = async (input: HTMLElement) => {
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "renamed" } });
    fireEvent.keyUp(input, { key: "d" });
    await act(async () => void fireEvent.keyDown(input, { key: "Enter" }));
  };

  test("esc while renaming cancels it: the late answer runs nothing", async () => {
    const lsp = pending();
    openRename(field);
    render(<RenameField queries={lsp.queries} />);
    const input = dom().getByLabelText("New name");
    await typeAndSubmit(input);

    expect(dom().getByRole("status").textContent).toBe("Renaming…");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(navigationStore.getState().rename).toBeNull();
    await lsp.answer();
    expect(lsp.ran).toEqual([]);
    expect(lsp.signals[0]?.aborted).toBe(true);
  });

  test("↵ again while renaming asks once and runs once", async () => {
    const lsp = pending();
    openRename(field);
    render(<RenameField queries={lsp.queries} />);
    const input = dom().getByLabelText("New name");
    await typeAndSubmit(input);
    await act(async () => void fireEvent.keyDown(input, { key: "Enter" }));
    await lsp.answer();

    expect(lsp.answers.length).toBe(1);
    expect(lsp.ran).toEqual(["run"]);
  });
  test("a field unmounted while renaming drops it: the late answer runs nothing", async () => {
    const lsp = pending();
    openRename(field);
    const { unmount } = render(<RenameField queries={lsp.queries} />);
    await typeAndSubmit(dom().getByLabelText("New name"));
    const open = navigationStore.getState().rename;
    unmount();
    await lsp.answer();

    expect(lsp.ran).toEqual([]);
    expect(lsp.signals[0]?.aborted).toBe(true);
    expect(navigationStore.getState().rename).toBe(open);
  });

  test("a field opened again at the same place drops the old rename and starts afresh", async () => {
    const lsp = pending();
    openRename(field);
    render(<RenameField queries={lsp.queries} />);
    await typeAndSubmit(dom().getByLabelText("New name"));
    act(() => openRename(field));
    await lsp.answer();

    expect(lsp.ran).toEqual([]);
    expect(lsp.signals[0]?.aborted).toBe(true);
    expect(dom().getByRole("status").textContent).toBe("↵ Rename");
    expect(navigationStore.getState().rename).not.toBeNull();
  });
});

describe("the workspace symbol search", () => {
  test("asks as you type and opens the chosen symbol", async () => {
    const seen: string[] = [];
    openSymbolSearch("file");
    // The dialog's portal is Mission Control's; its results are what this file adds.
    render(
      <Command shouldFilter={false}>
        <SymbolResults
          fileKey="file"
          queries={queries(
            [
              {
                label: "LanguageQueries",
                detail: "TypeScript · bundled",
                uri: "file:///code/polaris/queries.ts",
                range: { start: { line: 63, character: 0 }, end: { line: 63, character: 5 } },
              },
            ],
            seen
          )}
        />
      </Command>
    );

    expect(await dom().findByText("Type a symbol's name")).toBeTruthy();
    const input = dom().getByPlaceholderText("Go to symbol in workspace");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "Queries" } });
    fireEvent.keyUp(input, { key: "s" });
    const item = await dom().findByTestId("symbol-item", undefined, { timeout: 2000 });

    expect(item.textContent).toContain("queries.ts:64");
    fireEvent.click(item);
    await act(async () => undefined);
    expect(seen).toEqual(["workspaceSymbols:Queries", "navigate:LanguageQueries"]);
    expect(navigationStore.getState().symbols).toBeNull();
  });
});

describe("the workspace symbol search while it asks (05-3)", () => {
  const row = (label: string): LanguageRow => ({
    label,
    detail: "TypeScript",
    uri: `file:///code/${label}.ts`,
  });

  /** A lookup each test answers by hand, per query. */
  const pending = () => {
    const asks = new Map<
      string,
      { resolve: (rows: LanguageRow[]) => void; reject: (e: Error) => void }
    >();

    const lookup: Lookup = {
      lookup: (_key, _command, query) =>
        new Promise((resolve, reject) => void asks.set(query, { resolve, reject })),
      navigate: async () => undefined,
    };

    return { asks, lookup };
  };

  const mount = (lookup: Lookup | null) => {
    openSymbolSearch("file");
    render(
      <Command shouldFilter={false}>
        <SymbolResults fileKey="file" queries={lookup} />
      </Command>
    );
  };

  const type = (value: string) => {
    const input = dom().getByPlaceholderText("Go to symbol in workspace");
    fireEvent.change(input, { target: { value } });
  };

  /** Past the debounce: the lookup for `query` was asked. */
  const asked = (asks: Map<string, unknown>, query: string) =>
    waitFor(() => expect(asks.has(query)).toBe(true));

  test("a typed name reads Searching until its answer, never the hint", async () => {
    const { asks, lookup } = pending();
    mount(lookup);
    type("Que");

    expect(dom().queryByText("Type a symbol's name")).toBeNull();
    expect(dom().getByText("Searching…")).toBeTruthy();
    await asked(asks, "Que");
    expect(dom().getByText("Searching…")).toBeTruthy();
    await act(async () => asks.get("Que")?.resolve([]));
    expect(dom().getByText("No symbols match")).toBeTruthy();
  });

  test("a lookup that fails says so, and the hint never comes back", async () => {
    const { asks, lookup } = pending();
    mount(lookup);
    type("Que");
    await asked(asks, "Que");
    await act(async () => asks.get("Que")?.reject(new Error("server gone")));

    expect(dom().queryByText("Type a symbol's name")).toBeNull();
    expect(dom().getByText("Couldn't search symbols. Type again to retry.")).toBeTruthy();
  });

  test("retrying the exact name that failed reads Searching, then its new answer", async () => {
    const { asks, lookup } = pending();
    mount(lookup);
    type("Que");
    await asked(asks, "Que");
    await act(async () => asks.get("Que")?.reject(new Error("server gone")));
    asks.delete("Que");
    type("");
    type("Que");

    expect(dom().queryByText("Couldn't search symbols. Type again to retry.")).toBeNull();
    expect(dom().getByText("Searching…")).toBeTruthy();
    await asked(asks, "Que");
    await act(async () => asks.get("Que")?.resolve([row("LanguageQueries")]));
    expect(dom().getAllByTestId("symbol-item")).toHaveLength(1);
  });

  test("a changed name drops the last name's rows, so Enter can't open one", async () => {
    const { asks, lookup } = pending();
    mount(lookup);
    type("Que");
    await asked(asks, "Que");
    await act(async () => asks.get("Que")?.resolve([row("LanguageQueries")]));
    expect(dom().getAllByTestId("symbol-item")).toHaveLength(1);
    type("Quer");

    expect(dom().queryAllByTestId("symbol-item")).toHaveLength(0);
    expect(dom().getByText("Searching…")).toBeTruthy();
  });

  test("without language tooling it says search is unavailable, not to type", () => {
    mount(null);
    type("Que");

    expect(dom().queryByText("Type a symbol's name")).toBeNull();
    expect(dom().getByText("Symbol search isn't available for this file.")).toBeTruthy();
  });
});

describe("vim keys", () => {
  test("Back and Forward are unavailable with nowhere to go, so vim's own jumps run", () => {
    const byId = new Map(navigationContributions().map((c) => [c.id, c]));
    const enabled = (action: string) => byId.get(`editor.language.${action}`)?.handler.enabled?.();
    const file = { hostKey: "local", workspaceId: "w", path: "/a.ts" };
    const view = new EditorView();
    editorStore.setState({ active: { ...file, view } });

    try {
      expect(["definition", "back", "forward"].map(enabled)).toEqual([true, false, false]);

      editorPlaces.leave({ ...file, path: "/b.ts", line: 1, column: 1 });
      expect(["back", "forward"].map(enabled)).toEqual([true, false]);
    } finally {
      editorStore.setState({ active: null });
      view.destroy();
    }
  });
});

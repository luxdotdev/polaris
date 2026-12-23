/** 03-3's rows that need the real grid: a panel the view hid never comes back on its own. */
import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { wellAround } from "../../../test/wells.testing.ts";
import type { GridColumn } from "./columns.ts";
import { DataGrid, type GridEditing } from "./DataGrid.tsx";
import { emptySelection } from "./selection.ts";

const SIZES = { offsetWidth: 1200, offsetHeight: 800 } as const;

const originals = Object.keys(SIZES).map(
  (key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const
);

beforeAll(() => {
  for (const [key, size] of Object.entries(SIZES))
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => size });
});

afterAll(() => {
  for (const [key, descriptor] of originals)
    if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, key);
    else Object.defineProperty(HTMLElement.prototype, key, descriptor);
});

afterEach(() => {
  cleanup();
  setProps({ columns: COLUMNS, editing: EDITING });
});

const COLUMNS: ReadonlyArray<GridColumn> = [
  { name: "id", type: "int8" },
  { name: "name", type: "text" },
  { name: "note", type: "text" },
];

const ROWS = [
  [1, "Ada", "first"],
  [2, "Grace", "second"],
];

const EDITING: GridEditing = {
  editorAt: () => ({ kind: "text", nullable: true }),
  onStage: () => undefined,
  onUndo: () => undefined,
};

interface Props {
  readonly columns: ReadonlyArray<GridColumn>;
  readonly editing: GridEditing | undefined;
  readonly rows?: typeof ROWS;
}

const shown = createStore<Props>(() => ({ columns: COLUMNS, editing: EDITING }));

const setProps = (props: Props) => shown.setState(props, true);

const Harness = () => {
  const props = useStore(shown);
  const [selection, setSelection] = useState(emptySelection);

  return (
    <DataGrid
      label="people"
      subject="people"
      columns={props.columns}
      rows={props.rows ?? ROWS}
      {...(props.editing === undefined ? {} : { editing: props.editing })}
      selection={selection}
      onSelectionChange={setSelection}
    />
  );
};

const mount = () => {
  const store = createStore<AppState>(() => ({ ...initialState, density: "calm" }));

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
        <Harness />
      </TooltipProvider>
    </AppProvider>
  );
};

const cell = (row: number, col: number) => {
  const found = document.querySelector<HTMLElement>(`[data-row="${row}"] [data-col="${col}"]`);

  if (found === null) throw new Error(`no cell at ${row}, ${col}`);

  return found;
};

const press = (row: number, col: number, key: string) => {
  fireEvent.mouseDown(cell(row, col), { button: 0 });
  fireEvent.keyDown(screen.getByTestId("data-grid"), { key });
};

test("an editor hidden while the grid stopped editing doesn't come back when editing does", () => {
  mount();
  press(0, 1, "Enter");
  expect(screen.getByTestId("data-cell-editor-field")).toBeTruthy();

  act(() => setProps({ columns: COLUMNS, editing: undefined }));
  expect(screen.queryByTestId("data-cell-editor-field")).toBeNull();

  act(() => setProps({ columns: COLUMNS, editing: EDITING }));
  expect(screen.queryByTestId("data-cell-editor-field")).toBeNull();
});

test("an inspector whose column went away doesn't come back when the column does", () => {
  mount();
  press(0, 2, " ");
  expect(screen.getByTestId("data-cell-inspector").getAttribute("aria-label")).toBe("note, row 1");

  act(() => setProps({ columns: COLUMNS.slice(0, 2), editing: EDITING }));
  expect(screen.queryByTestId("data-cell-inspector")).toBeNull();

  act(() => setProps({ columns: COLUMNS, editing: EDITING }));
  expect(screen.queryByTestId("data-cell-inspector")).toBeNull();
});

test("an inspector whose row went away with a shorter read doesn't come back when the row does", () => {
  mount();
  press(1, 2, " ");
  expect(screen.getByTestId("data-cell-inspector").getAttribute("aria-label")).toBe("note, row 2");

  act(() => setProps({ columns: COLUMNS, editing: EDITING, rows: ROWS.slice(0, 1) }));
  expect(screen.queryByTestId("data-cell-inspector")).toBeNull();

  act(() => setProps({ columns: COLUMNS, editing: EDITING }));
  expect(screen.queryByTestId("data-cell-inspector")).toBeNull();
});

test("the inspected value's well is flat inside the bordered inspector (ENG-1316)", () => {
  mount();
  press(0, 2, " ");

  const value = within(screen.getByTestId("data-cell-inspector")).getByText("first");

  expect(wellAround(value)).toEqual({ outlined: false, raised: true });
});

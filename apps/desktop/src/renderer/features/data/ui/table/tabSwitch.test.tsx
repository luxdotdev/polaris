/** Switching Table tabs reuses the body's elements (03-2, 03-3): nothing of one tab shows on another. */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "bun:test";
import { fixtureDataApi } from "../../preview/fixtureApi.ts";
import { focusDataTab, openTable } from "../../model/store.ts";
import { FIXTURE_INVOICES } from "../../preview/fixtures.ts";
import {
  at,
  cell,
  footer,
  grid,
  installGridHarness,
  mount,
  tabOn,
} from "./edits/edits.testing.tsx";

installGridHarness();

const INVOICES = tabOn("app", "invoices");

const CUSTOMERS = tabOn("app", "customers");

const well = () => screen.getByLabelText<HTMLInputElement>("Filter rows");

/** Both tabs open, invoices showing with its rows read. */
const twoTabs = async () => {
  act(() => {
    openTable("app", CUSTOMERS.ref, at);
    openTable("app", INVOICES.ref, at);
  });
  mount(fixtureDataApi(), INVOICES, "active");
  await waitFor(() => expect(footer()).toContain(`${FIXTURE_INVOICES.length} rows`));
};

const show = async (tab: typeof INVOICES) => {
  act(() => focusDataTab(tab.id, at));
  await waitFor(() => expect(grid().getAttribute("aria-label")).toBe(tab.table));
};

test("03-2: a draft typed in one tab stays there; the other tab's well shows its own filter", async () => {
  await twoTabs();
  fireEvent.change(well(), { target: { value: "status = 'paid'" } });
  expect(screen.getByText("↵ to filter")).toBeTruthy();

  await show(CUSTOMERS);
  expect(well().value).toBe("");
  expect(screen.queryByText("↵ to filter")).toBeNull();

  // ↵ on the other tab applies its own (empty) draft, not the first tab's text.
  fireEvent.keyDown(well(), { key: "Enter" });
  expect(grid().getAttribute("aria-label")).toBe("customers");

  // Back on the first tab, its draft is still there, still pending.
  await show(INVOICES);
  expect(well().value).toBe("status = 'paid'");
  expect(screen.getByText("↵ to filter")).toBeTruthy();
});

test("03-2: the completion popup of one tab's columns closes when another tab shows", async () => {
  await twoTabs();
  fireEvent.change(well(), { target: { value: "sta", selectionStart: 3 } });
  expect(screen.getAllByTestId("data-filter-completion").length).toBeGreaterThan(0);

  await show(CUSTOMERS);
  expect(screen.queryAllByTestId("data-filter-completion")).toHaveLength(0);

  // Back on the first tab, the popup stays closed until the user types again.
  await show(INVOICES);
  expect(screen.queryAllByTestId("data-filter-completion")).toHaveLength(0);
});

test("03-2: esc puts back the applied filter even when the draft differs from it only in spaces", async () => {
  await twoTabs();
  fireEvent.change(well(), { target: { value: "  " } });
  expect(screen.queryByText("↵ to filter")).toBeNull();

  fireEvent.keyDown(well(), { key: "Escape" });
  expect(well().value).toBe("");
});

test("03-3: the inspector open on one tab's cell closes when another tab shows", async () => {
  await twoTabs();
  fireEvent.mouseDown(cell(0, 1), { button: 0 });
  fireEvent.keyDown(grid(), { key: " " });
  expect(screen.getByTestId("data-cell-inspector").getAttribute("aria-label")).toBe(
    "number, row 1"
  );

  await show(CUSTOMERS);
  expect(screen.queryByTestId("data-cell-inspector")).toBeNull();
});

test("03-3: an applied filter replaces the rows, and the inspector open on the old ones closes", async () => {
  await twoTabs();
  fireEvent.mouseDown(cell(0, 1), { button: 0 });
  fireEvent.keyDown(grid(), { key: " " });
  expect(screen.getByTestId("data-cell-inspector")).toBeTruthy();

  fireEvent.change(well(), { target: { value: "status = 'paid'" } });
  fireEvent.keyDown(well(), { key: "Enter" });
  await waitFor(() => expect(grid().getAttribute("aria-label")).toContain("where"));
  expect(screen.queryByTestId("data-cell-inspector")).toBeNull();
});

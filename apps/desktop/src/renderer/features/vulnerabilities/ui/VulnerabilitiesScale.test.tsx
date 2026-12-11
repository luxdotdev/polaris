/** Thousands of records (an imported report) mount a screenful, and focus stays in the list. */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "bun:test";
import { updateView } from "../model/store.ts";
import { fixtureVulnerabilitiesApi } from "../preview/fixtureApi.ts";
import { fixtureSweeps, importedSweeps, importedVulnerabilities } from "../preview/records.ts";
import { AT, mount, installVulnerabilitiesLayout } from "./mount.testing.tsx";

const NOW = Date.now();

const MANY = 3000;

installVulnerabilitiesLayout();

const imported = importedVulnerabilities(NOW, MANY);

const detailTitle = () =>
  screen.getByTestId("vulnerability-detail").querySelector("h2")?.textContent;

test("a few thousand records mount only a screenful, and Down walks past the mounted rows", async () => {
  mount(fixtureVulnerabilitiesApi({ vulnerabilities: imported, sweeps: fixtureSweeps(NOW) }));

  await waitFor(() => expect(screen.getAllByTestId("vulnerability-row").length).toBeGreaterThan(0));
  const mounted = screen.getAllByTestId("vulnerability-row").length;

  expect(mounted).toBeLessThan(60);
  expect(detailTitle()).toBe("Imported finding 0");

  const list = screen.getByTestId("vulnerabilities-list");

  for (let i = 0; i < mounted + 5; i++) fireEvent.keyDown(list, { key: "ArrowDown" });

  await waitFor(() => expect(detailTitle()).toBe(`Imported finding ${mounted + 5}`));
  expect(screen.getAllByTestId("vulnerability-row").length).toBeLessThan(60);

  fireEvent.keyDown(list, { key: "ArrowUp" });
  await waitFor(() => expect(detailTitle()).toBe(`Imported finding ${mounted + 4}`));
});

test("a few thousand Sweeps mount only a screenful", async () => {
  const sweeps = importedSweeps(NOW, 2000);

  updateView(AT, { tab: "sweeps" });
  mount(fixtureVulnerabilitiesApi({ vulnerabilities: imported.slice(0, 1), sweeps }));

  await waitFor(() => expect(screen.getAllByTestId("sweep-row").length).toBeGreaterThan(0));
  expect(screen.getAllByTestId("sweep-row").length).toBeLessThan(60);
  expect(within(screen.getByTestId("sweep-detail")).getByText("Imported run 2000")).toBeTruthy();
});

const sweepTitle = () => screen.getByTestId("sweep-detail").querySelector("h2")?.textContent;

const LISTS = [
  {
    name: "Vulnerabilities",
    list: "vulnerabilities-list",
    row: "vulnerability-row",
    far: "Imported finding 500",
    next: "Imported finding 1",
    title: detailTitle,
    setup: () =>
      mount(fixtureVulnerabilitiesApi({ vulnerabilities: imported, sweeps: fixtureSweeps(NOW) })),
  },
  {
    name: "Sweeps",
    list: "sweeps-list",
    row: "sweep-row",
    far: "Imported run 1500",
    next: "Imported run 1999",
    title: sweepTitle,
    setup: () => {
      updateView(AT, { tab: "sweeps" });
      mount(
        fixtureVulnerabilitiesApi({
          vulnerabilities: imported.slice(0, 1),
          sweeps: importedSweeps(NOW, 2000),
        })
      );
    },
  },
] as const;

for (const { name, list, row, far, next, title, setup } of LISTS)
  test(`${name}: a focused row scrolled far out stays focused, and Down still moves the selection`, async () => {
    setup();

    const selected = await waitFor(() => {
      const found = screen
        .getAllByTestId(row)
        .find((r) => r.getAttribute("aria-current") === "true");

      if (found === undefined) throw new Error("no selected row yet");

      return found;
    });

    act(() => selected.focus());
    expect(document.activeElement).toBe(selected);

    const scroller = screen.getByTestId(list);

    act(() => {
      scroller.scrollTop = 56 * 500;
      fireEvent.scroll(scroller);
    });
    await waitFor(() => expect(screen.getByText(far)).toBeTruthy());

    expect(selected.isConnected).toBe(true);
    expect(document.activeElement).toBe(selected);

    fireEvent.keyDown(selected, { key: "ArrowDown" });
    await waitFor(() => expect(title()).toBe(next));
  });

test("all checkouts in parts: a few thousand records across parts still mount only a screenful", async () => {
  mount(
    fixtureVulnerabilitiesApi(
      { vulnerabilities: imported, sweeps: fixtureSweeps(NOW) },
      { partSize: 1000 }
    )
  );

  await waitFor(() => expect(detailTitle()).toBe("Imported finding 0"));
  await waitFor(() => expect(screen.getByText(/^3000 ·/)).toBeTruthy());
  expect(screen.getAllByTestId("vulnerability-row").length).toBeLessThan(60);
  expect(screen.getAllByTestId("row-checkout")[0]?.textContent).toBe("workspace directory");
});

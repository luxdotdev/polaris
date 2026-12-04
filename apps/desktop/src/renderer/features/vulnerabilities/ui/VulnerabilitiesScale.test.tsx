/** Thousands of records (an imported report) mount a screenful, and links open the record asked. */
import { VulnerabilityId } from "@polaris/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "bun:test";
import { openVulnerabilities } from "../../../routes/vulnerabilities.ts";
import { useShellActions } from "../../../shell/hooks.ts";
import { DEFAULT_FACETS } from "../model/facets.ts";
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

/** A conversation row's "Open in Vulnerabilities", as V2 sends it. */
const OpenLink = ({ id }: { readonly id: string }) => {
  const actions = useShellActions();

  return (
    <button
      type="button"
      data-testid="link"
      onClick={() =>
        openVulnerabilities(actions, {
          view: "vulnerabilities",
          ...AT,
          vulnerabilityId: VulnerabilityId.make(id),
        })
      }
    >
      Open
    </button>
  );
};

test("a link to a record the filters hide selects it and shows its status", async () => {
  mount(fixtureVulnerabilitiesApi(), <OpenLink id="V-11" />);
  await waitFor(() => expect(screen.getAllByTestId("vulnerability-row").length).toBe(7));

  act(() => updateView(AT, { facets: { ...DEFAULT_FACETS, status: "fixed", text: "reset" } }));
  fireEvent.click(screen.getByTestId("link"));

  await waitFor(() =>
    expect(screen.getByTestId("vulnerability-detail").textContent).toContain("Dismissed")
  );

  const selected = screen
    .getAllByTestId("vulnerability-row")
    .filter((r) => r.getAttribute("aria-current") === "true");

  expect(selected).toHaveLength(1);
  expect(screen.getAllByTestId("vulnerability-row")).toHaveLength(1);
});

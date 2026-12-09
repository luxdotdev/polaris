/** The Vulnerabilities view end to end on the fixture api, recording what it asks of it. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "bun:test";
import { updateView } from "../model/store.ts";
import { fixtureVulnerabilitiesApi } from "../preview/fixtureApi.ts";
import { AT, mount, installVulnerabilitiesLayout } from "./mount.testing.tsx";

installVulnerabilitiesLayout();

const titles = () =>
  screen.getAllByTestId("vulnerability-row").map((r) => r.querySelector(".text-body")?.textContent);

const open = async (title: string) => {
  await waitFor(() => expect(titles()).toContain(title));

  const row = screen
    .getAllByTestId("vulnerability-row")
    .find((r) => r.textContent?.includes(title));

  if (row === undefined) throw new Error(`No row for ${title}`);
  fireEvent.click(row);
};

test("Open records rank by Severity, then Proved before Reasoned, and say what the filter hides", async () => {
  mount(fixtureVulnerabilitiesApi());

  await waitFor(() => expect(titles()).toHaveLength(7));
  expect(titles()).toEqual([
    "Shared links use ids anyone can guess",
    "Uploaded HTML is served inline on the app's origin",
    "Admin export skips the organization check",
    "Reset token still works after it is used",
    "Sign-in has no rate limit",
    "Debug route is mounted outside tests",
    "No Content-Security-Policy header",
  ]);
  expect(
    screen.getByText(/3 fixed and 1 dismissed are hidden by the status filter\./)
  ).toBeTruthy();
});

test("a disputed record shows each sweep's Severity and that it ranks by the highest", async () => {
  mount(fixtureVulnerabilitiesApi());
  await open("Uploaded HTML is served inline on the app's origin");

  const credits = await screen.findByTestId("vulnerability-credits");

  // ENG-1283 Q1-A: a short "Found by" label in mono caps; who found it as a sentence-case caption.
  const foundBy = within(credits).getByTestId("vulnerability-found-by");

  expect(within(credits).getByRole("heading").textContent).toBe("Found by");
  expect(foundBy.textContent).toBe("Both sweeps · 2 models");
  expect(foundBy.className).not.toMatch(/uppercase|font-mono/);
  expect(within(credits).getByTestId("vulnerability-disagreement").textContent).toBe(
    "The sweeps disagree: S2 rated it High, S5 rated it Critical. It shows the highest, Critical."
  );
});

test("an agent's proposal dismisses nothing until the user accepts it, with its reason and note", async () => {
  const api = fixtureVulnerabilitiesApi();

  mount(api);
  await open("Debug route is mounted outside tests");

  const card = await screen.findByTestId("vulnerability-proposal");

  expect(card.textContent).toContain("S3 proposes dismissing it as Used in tests");
  expect(api.dismissed).toEqual([]);

  fireEvent.click(within(card).getByTestId("vulnerability-proposal-accept"));

  await waitFor(() => expect(api.dismissed).toHaveLength(1));
  expect(api.dismissed[0]).toMatchObject({ reason: "used-in-tests" });
  expect(api.dismissed[0]?.note).toContain("NODE_ENV is test");
  // Dismissed leaves the Open list.
  await waitFor(() => expect(titles()).not.toContain("Debug route is mounted outside tests"));
});

test("Mitigated can't be dismissed without saying what stops it", async () => {
  const api = fixtureVulnerabilitiesApi();

  mount(api);
  await open("Reset token still works after it is used");
  fireEvent.click(await screen.findByTestId("vulnerability-dismiss"));

  const menu = await screen.findByTestId("vulnerability-dismiss-menu");

  fireEvent.click(within(menu).getByRole("radio", { name: /Mitigated/ }));
  const confirm = within(menu).getByTestId<HTMLButtonElement>("vulnerability-dismiss-confirm");

  expect(confirm.textContent).toBe("Dismiss as Mitigated");
  expect(confirm.disabled).toBe(true);

  fireEvent.change(within(menu).getByTestId("vulnerability-dismiss-note"), {
    target: { value: "Reset tokens are single-use at the proxy." },
  });
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);

  await waitFor(() => expect(api.dismissed).toHaveLength(1));
  expect(api.dismissed[0]).toMatchObject({
    reason: "mitigated",
    note: "Reset tokens are single-use at the proxy.",
  });
});

test("a Workspace with nothing recorded offers a sweep and hides the facets", async () => {
  mount(fixtureVulnerabilitiesApi({ vulnerabilities: [], sweeps: [] }));

  expect((await screen.findByTestId("vulnerabilities-empty")).textContent).toContain(
    "No sweeps of parcelbox yet"
  );
  expect(screen.getByTestId("vulnerabilities-sidebar").textContent).toContain(
    "Filters for status, evidence, severity and sweep appear once something is recorded."
  );
  expect(screen.queryByRole("region", { name: "Status" })).toBeNull();
});

test("a pre-existing record carries its label on its row and in its detail; others don't", async () => {
  mount(fixtureVulnerabilitiesApi());
  await waitFor(() => expect(titles()).toHaveLength(7));

  const labelled = screen
    .getAllByTestId("vulnerability-row")
    .filter((r) => within(r).queryByTestId("pre-existing-label") !== null)
    .map((r) => r.querySelector(".text-body")?.textContent);

  expect(labelled).toEqual(["Sign-in has no rate limit", "No Content-Security-Policy header"]);

  await open("Sign-in has no rate limit");
  const detail = await screen.findByTestId("vulnerability-detail");

  expect(within(detail).getByTestId("pre-existing-label").textContent).toBe("pre-existing");
});

test("a Sweep's Found list labels its pre-existing record and leaves the others plain", async () => {
  updateView(AT, { tab: "sweeps" });
  mount(fixtureVulnerabilitiesApi());

  await waitFor(() => expect(screen.getAllByTestId("sweep-row").length).toBeGreaterThan(0));

  const s1 = screen
    .getAllByTestId("sweep-row")
    .find((r) => r.textContent?.includes("Sign-in and sessions"));

  if (s1 === undefined) throw new Error("No row for S1");
  fireEvent.click(s1);

  const found = await screen.findByRole("region", { name: "Found" });

  const label = (title: string) => {
    const row = within(found)
      .getAllByRole("listitem")
      .find((r) => r.textContent?.includes(title));

    if (row === undefined) throw new Error(`No Found row for ${title}`);

    return within(row).queryByTestId("pre-existing-label")?.textContent ?? null;
  };

  expect(label("Sign-in has no rate limit")).toBe("pre-existing");
  expect(label("Reset token still works after it is used")).toBeNull();
});

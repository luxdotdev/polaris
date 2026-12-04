/** A link into the view opens its exact Host, Workspace and record, or says why it can't. */
import { VulnerabilityId, WorkspaceId } from "@polaris/protocol";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "bun:test";
import {
  openVulnerabilities,
  type VulnerabilitiesIntent,
  vulnerabilitiesRoute,
} from "../../../routes/vulnerabilities.ts";
import { useShellActions } from "../../../shell/hooks.ts";
import { DEFAULT_FACETS } from "../model/facets.ts";
import { updateView } from "../model/store.ts";
import { fixtureVulnerabilitiesApi } from "../preview/fixtureApi.ts";
import { AT, installVulnerabilitiesLayout, mount } from "./mount.testing.tsx";

installVulnerabilitiesLayout();

/** A conversation row's "Open in Vulnerabilities", as V2 sends it. */
const Link = ({ intent }: { readonly intent: VulnerabilitiesIntent }) => {
  const actions = useShellActions();

  return (
    <button type="button" data-testid="link" onClick={() => openVulnerabilities(actions, intent)}>
      Open
    </button>
  );
};

const to = (id: string | null, at: Partial<typeof AT> = {}): VulnerabilitiesIntent => ({
  view: "vulnerabilities",
  ...AT,
  ...at,
  vulnerabilityId: id === null ? null : VulnerabilityId.make(id),
});

const rows = () => screen.queryAllByTestId("vulnerability-row");

const detailTitle = () =>
  screen.queryByTestId("vulnerability-detail")?.querySelector("h2")?.textContent;

const ready = () => waitFor(() => expect(rows()).toHaveLength(7));

test("a link to a record the filters hide selects it and shows its status", async () => {
  mount(fixtureVulnerabilitiesApi(), <Link intent={to("V-11")} />);
  await ready();

  act(() => updateView(AT, { facets: { ...DEFAULT_FACETS, status: "fixed", text: "reset" } }));
  fireEvent.click(screen.getByTestId("link"));

  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(rows()[0]?.getAttribute("aria-current")).toBe("true");
  expect(screen.getByTestId("vulnerability-detail").textContent).toContain("Dismissed");
});

test("a malformed intent is dropped: nothing changes and it isn't kept", async () => {
  mount(fixtureVulnerabilitiesApi());
  await ready();

  // SAFETY: deliberately malformed (no record is V-0), as a sender's bug would send it.
  const malformed = "V-0" as VulnerabilityId;

  act(() => vulnerabilitiesRoute.setState({ intent: { ...to(null), vulnerabilityId: malformed } }));

  await waitFor(() => expect(vulnerabilitiesRoute.getState().intent).toBeNull());
  expect(detailTitle()).toBe("Shared links use ids anyone can guess");
  expect(screen.queryByTestId("vulnerability-missing")).toBeNull();
  expect(screen.queryByTestId("vulnerabilities-link-problem")).toBeNull();
});

const STALE = [
  {
    name: "a Host this app doesn't have",
    intent: to("V-11", { hostKey: "host-elsewhere" }),
    offline: false,
    title: "That workspace isn’t connected",
  },
  {
    name: "a Host that isn't connected",
    intent: to("V-11"),
    offline: true,
    title: "That workspace isn’t connected",
  },
  {
    name: "a Workspace the Host doesn't have",
    intent: to("V-11", { workspaceId: WorkspaceId.make("w-removed") }),
    offline: false,
    title: "That workspace isn’t on Mac Studio",
  },
] as const;

for (const { name, intent, offline, title } of STALE)
  test(`a link to ${name} says so and opens nothing else`, async () => {
    mount(fixtureVulnerabilitiesApi(), <Link intent={intent} />, (s) =>
      offline
        ? { ...s, hosts: s.hosts.map((h) => ({ ...h, status: { ...h.status, state: "offline" } })) }
        : s
    );

    if (!offline) await ready();
    fireEvent.click(screen.getByTestId("link"));

    const notice = await screen.findByTestId("vulnerabilities-link-problem");

    expect(notice.textContent).toContain(title);
    expect(screen.queryByTestId("vulnerability-detail")).toBeNull();

    fireEvent.click(screen.getByText("Show the selected workspace"));
    await waitFor(() => expect(screen.queryByTestId("vulnerabilities-link-problem")).toBeNull());

    if (!offline) expect(detailTitle()).toBe("Shared links use ids anyone can guess");
  });

test("a link to a record this Workspace doesn't have says so, until another is opened", async () => {
  mount(fixtureVulnerabilitiesApi(), <Link intent={to("V-404")} />);
  await ready();
  fireEvent.click(screen.getByTestId("link"));

  expect((await screen.findByTestId("vulnerability-missing")).textContent).toContain(
    "V-404 isn’t in this workspace"
  );
  expect(screen.queryByTestId("vulnerability-detail")).toBeNull();

  const row = rows()[1];

  if (row === undefined) throw new Error("no second row");
  fireEvent.click(row);
  await waitFor(() => expect(screen.queryByTestId("vulnerability-missing")).toBeNull());
  expect(detailTitle()).toBe("Uploaded HTML is served inline on the app's origin");
});

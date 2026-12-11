/** The Vulnerabilities view end to end on the fixture api, recording what it asks of it. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import { CommandId, VulnerabilityId } from "@polaris/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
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

test("15-7: opening Vulnerabilities while the Host is offline shows a Host-away state instead of a blank panel", async () => {
  const base = fixtureVulnerabilitiesApi();

  const silentOfflineApi = {
    ...base,
    watch: (
      _at: Parameters<typeof base.watch>[0],
      _checkout: Parameters<typeof base.watch>[1],
      on: Parameters<typeof base.watch>[2]
    ) => {
      queueMicrotask(() => on.end?.({ code: "Disconnected", message: "The connection closed" }));

      return () => undefined;
    },
  };

  mount(silentOfflineApi, null, (s) => ({
    ...s,
    hosts: s.hosts.map((h) => ({ ...h, status: { ...h.status, state: "offline" as const } })),
  }));

  const away = await screen.findByTestId("vulnerabilities-host-away");

  expect(away.textContent).toContain("Mac Studio is offline");
  expect(within(away).getByRole("button", { name: "Reconnect" })).toBeTruthy();
  expect(screen.queryByTestId("vulnerabilities-unavailable")).toBeNull();
});

test("15-7: a watch failure after loading keeps the book with a Retry banner, and Retry recovers", async () => {
  const base = fixtureVulnerabilitiesApi();
  let watcher: Parameters<typeof base.watch>[2] | null = null;

  const controlled = {
    ...base,
    watch: (
      at: Parameters<typeof base.watch>[0],
      checkout: Parameters<typeof base.watch>[1],
      on: Parameters<typeof base.watch>[2]
    ) => {
      watcher = on;

      return base.watch(at, checkout, on);
    },
  };

  mount(controlled);
  await waitFor(() => expect(titles()).toHaveLength(7));

  act(() => {
    watcher?.end?.({ code: "StreamBroken", message: "The watch stream failed" });
  });

  const banner = await screen.findByTestId("vulnerabilities-feed-error");

  expect(banner.textContent).toContain("The watch stream failed");
  expect(titles()).toHaveLength(7);

  fireEvent.click(within(banner).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByTestId("vulnerabilities-feed-error")).toBeNull());
  expect(titles()).toHaveLength(7);
});

test("15-7: when Host drops after loading (even if end arrives first), HostAwayBanner keeps the book and reconnect recovers", async () => {
  const base = fixtureVulnerabilitiesApi();
  let watcher: Parameters<typeof base.watch>[2] | null = null;

  const controlled = {
    ...base,
    watch: (
      at: Parameters<typeof base.watch>[0],
      checkout: Parameters<typeof base.watch>[1],
      on: Parameters<typeof base.watch>[2]
    ) => {
      watcher = on;

      return base.watch(at, checkout, on);
    },
  };

  const { store } = mount(controlled);

  await waitFor(() => expect(titles()).toHaveLength(7));

  act(() => {
    watcher?.end?.({ code: "Disconnected", message: "Connection closed" });
    store.setState((s) => ({
      hosts: s.hosts.map((h) => ({
        ...h,
        status: { ...h.status, state: "reconnecting" as const },
      })),
    }));
  });

  const away = await screen.findByTestId("vulnerabilities-host-away");

  expect(away.textContent).toContain("Reconnecting to Mac Studio");
  expect(screen.queryByTestId("vulnerabilities-feed-error")).toBeNull();
  expect(titles()).toHaveLength(7);

  act(() => {
    store.setState((s) => ({
      hosts: s.hosts.map((h) => ({
        ...h,
        status: { ...h.status, state: "connected" as const, epoch: h.status.epoch + 1 },
      })),
    }));
  });

  await waitFor(() => expect(screen.queryByTestId("vulnerabilities-host-away")).toBeNull());
  expect(titles()).toHaveLength(7);
});

test("15-7: filters that match nothing render an explicit no-match right pane instead of a blank area", async () => {
  mount(fixtureVulnerabilitiesApi());
  await waitFor(() => expect(titles()).toHaveLength(7));

  fireEvent.change(screen.getByTestId("vulnerabilities-filter"), {
    target: { value: "zzzz-no-such-vulnerability" },
  });

  expect((await screen.findByTestId("vulnerability-no-match")).textContent).toContain(
    "No matching vulnerability"
  );
  expect(screen.queryByTestId("vulnerability-detail")).toBeNull();
});

test("15-8 (ENG-1524): a refused dismiss shows once and never leaks onto the next record opened", async () => {
  const base = fixtureVulnerabilitiesApi();

  const refusingApi = {
    ...base,
    dismiss: async () => ({
      ok: false as const,
      error: { code: "Conflict", message: "Refused on V-1" },
    }),
  };

  mount(refusingApi);
  await open("Shared links use ids anyone can guess");

  fireEvent.click(await screen.findByTestId("vulnerability-dismiss"));
  const menu = await screen.findByTestId("vulnerability-dismiss-menu");

  fireEvent.click(within(menu).getByRole("radio", { name: /False positive/ }));
  fireEvent.click(within(menu).getByTestId("vulnerability-dismiss-confirm"));

  // While the menu is open, the refusal renders once (not duplicated in both menu and detail).
  await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(1));
  expect(screen.getByRole("alert").textContent).toContain("Refused on V-1");

  // Close menu and open another record: V-1's refusal must not follow to V-7.
  fireEvent.click(within(menu).getByRole("button", { name: "Cancel" }));
  await open("Uploaded HTML is served inline on the app's origin");

  const detail = await screen.findByTestId("vulnerability-detail");

  expect(detail.getAttribute("aria-label")).toBe(
    "Uploaded HTML is served inline on the app's origin"
  );
  expect(within(detail).queryByRole("alert")).toBeNull();

  // Returning to V-1 still shows V-1's refusal once, and reopening the menu starts fresh.
  await open("Shared links use ids anyone can guess");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Refused on V-1"));

  fireEvent.click(screen.getByTestId("vulnerability-dismiss"));
  const reopenedMenu = await screen.findByTestId("vulnerability-dismiss-menu");

  expect(within(reopenedMenu).queryByRole("alert")).toBeNull();
  expect(within(reopenedMenu).queryByTestId("vulnerability-dismiss-note")).toBeNull();
});

test("15-8 (ENG-1524): a refusal on record A does not render on record B after selection changes", async () => {
  const base = fixtureVulnerabilitiesApi();

  const refusingApi = {
    ...base,
    dismiss: async () => ({
      ok: false as const,
      error: { code: "Conflict", message: "Refused on V-9" },
    }),
  };

  mount(refusingApi);
  await open("Debug route is mounted outside tests");

  const card = await screen.findByTestId("vulnerability-proposal");

  fireEvent.click(within(card).getByTestId("vulnerability-proposal-accept"));

  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Refused on V-9"));

  await open("Uploaded HTML is served inline on the app's origin");

  const detail = await screen.findByTestId("vulnerability-detail");

  expect(detail.getAttribute("aria-label")).toBe(
    "Uploaded HTML is served inline on the app's origin"
  );
  expect(within(detail).queryByRole("alert")).toBeNull();
});

test("15-8: ProposalCard accept ignores double clicks, survives switching records, and Reopen has pending state", async () => {
  const base = fixtureVulnerabilitiesApi();
  let dismissCalls = 0;
  let resolveDismiss: ((r: Awaited<ReturnType<typeof base.dismiss>>) => void) | null = null;
  let reopenCalls = 0;
  let resolveReopen: ((r: Awaited<ReturnType<typeof base.reopen>>) => void) | null = null;

  const heldApi = {
    ...base,
    dismiss: async () => {
      dismissCalls++;

      return await new Promise<Awaited<ReturnType<typeof base.dismiss>>>((resolve) => {
        resolveDismiss = resolve;
      });
    },
    reopen: async () => {
      reopenCalls++;

      return await new Promise<Awaited<ReturnType<typeof base.reopen>>>((resolve) => {
        resolveReopen = resolve;
      });
    },
  };

  mount(heldApi);
  await open("Debug route is mounted outside tests");

  const card = await screen.findByTestId("vulnerability-proposal");
  const accept = within(card).getByTestId<HTMLButtonElement>("vulnerability-proposal-accept");

  fireEvent.click(accept);
  fireEvent.click(accept);
  expect(dismissCalls).toBe(1);
  expect(accept.disabled).toBe(true);

  // Switch away and back while in flight: pending state survives the unmount of Detail.
  await open("Uploaded HTML is served inline on the app's origin");
  await open("Debug route is mounted outside tests");

  const returnedAccept = within(
    await screen.findByTestId("vulnerability-proposal")
  ).getByTestId<HTMLButtonElement>("vulnerability-proposal-accept");

  expect(returnedAccept.disabled).toBe(true);

  const dismissed = await base.dismiss(AT, {
    commandId: CommandId.make("cmd-test-1"),
    vulnerabilityId: VulnerabilityId.make("V-9"),
    reason: "used-in-tests",
    note: null,
  });

  await act(async () => {
    resolveDismiss?.(dismissed);
  });

  // Switch to Dismissed tab and verify Reopen prevents double submits while pending.
  act(() =>
    updateView(AT, {
      facets: { status: "dismissed", evidence: null, severity: null, sweep: null, text: "" },
    })
  );
  await open("Debug route is mounted outside tests");

  const reopen = await screen.findByTestId<HTMLButtonElement>("vulnerability-reopen");

  fireEvent.click(reopen);
  fireEvent.click(reopen);
  expect(reopenCalls).toBe(1);
  expect(reopen.disabled).toBe(true);

  await act(async () => {
    resolveReopen?.({ ok: false, error: { code: "Conflict", message: "Can’t reopen right now" } });
  });

  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("Can’t reopen right now")
  );
});

test("RVN 3 (ENG-1540): while the Host is away, Dismiss, a proposal's accept, Reopen and Start a sweep are disabled and the banner says so", async () => {
  const base = fixtureVulnerabilitiesApi();
  let commands = 0;

  const countingApi = {
    ...base,
    dismiss: async (...args: Parameters<typeof base.dismiss>) => {
      commands++;

      return await base.dismiss(...args);
    },
    reopen: async (...args: Parameters<typeof base.reopen>) => {
      commands++;

      return await base.reopen(...args);
    },
  };

  const { store } = mount(countingApi);

  await open("Debug route is mounted outside tests");
  await screen.findByTestId("vulnerability-proposal");

  act(() => {
    store.setState((s) => ({
      hosts: s.hosts.map((h) => ({ ...h, status: { ...h.status, state: "offline" as const } })),
    }));
  });

  const away = await screen.findByTestId("vulnerabilities-host-away");

  expect(away.textContent).toContain(
    "Dismiss, reopen and new sweeps are unavailable until it’s back."
  );

  const disabled = (id: string) => screen.getByTestId<HTMLButtonElement>(id).disabled;

  expect(disabled("vulnerability-dismiss")).toBe(true);
  expect(disabled("vulnerability-proposal-accept")).toBe(true);
  expect(disabled("vulnerabilities-start-sweep")).toBe(true);

  const card = screen.getByTestId("vulnerability-proposal");

  expect(
    within(card).getByRole<HTMLButtonElement>("button", { name: "Another reason" }).disabled
  ).toBe(true);

  fireEvent.click(screen.getByTestId("vulnerability-proposal-accept"));

  act(() =>
    updateView(AT, {
      facets: { status: "dismissed", evidence: null, severity: null, sweep: null, text: "" },
    })
  );
  await open("Stack traces in error pages");

  const reopen = await screen.findByTestId<HTMLButtonElement>("vulnerability-reopen");

  expect(reopen.disabled).toBe(true);
  fireEvent.click(reopen);
  expect(commands).toBe(0);
});

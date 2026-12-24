/** Books in the view (ADR 0146): the all-checkouts default, the picker, removed books, and the Lead's dismissal. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import {
  Dismissal,
  LeadDismissal,
  SessionId,
  VULNERABILITY_BOOKS_CAPABILITY,
  VulnerabilityFeedItem,
  VulnerabilityId,
  VulnerabilityList,
} from "@polaris/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "bun:test";
import type { AppState } from "../../../store/store.ts";
import { checkoutId, checkoutOf } from "../model/books.ts";
import { booksFixture, SESSION_COOKIE_KEY } from "../preview/books.ts";
import { type FixtureOptions, fixtureVulnerabilitiesApi } from "../preview/fixtureApi.ts";
import { fixtureVulnerabilities, patchVulnerability } from "../preview/records.ts";
import { AT, mount, installVulnerabilitiesLayout } from "./mount.testing.tsx";
import { updateView } from "../model/store.ts";

installVulnerabilitiesLayout();

const NOW = Date.now();

const books = (options: Omit<FixtureOptions, "books"> = {}) => {
  const fixture = booksFixture(NOW);

  return fixtureVulnerabilitiesApi(fixture.records, { books: fixture.books, ...options });
};

const rows = () => screen.queryAllByTestId("vulnerability-row");

const rowOf = (title: string) => {
  const row = rows().find((r) => r.textContent?.includes(title));

  if (row === undefined) throw new Error(`No row for ${title}`);

  return row;
};

const pick = async (name: string) => {
  fireEvent.click(await screen.findByTestId("checkout-picker"));
  const menu = await screen.findByTestId("checkout-picker-menu");

  const option = within(menu)
    .getAllByTestId("checkout-option")
    .find((o) => o.textContent?.includes(name));

  if (option === undefined) throw new Error(`No checkout ${name}`);
  fireEvent.click(option);
};

const withoutBooks = (s: AppState): AppState => ({
  ...s,
  hosts: s.hosts.map((h) => ({
    ...h,
    status: {
      ...h.status,
      capabilities: h.status.capabilities.filter((c) => c !== VULNERABILITY_BOOKS_CAPABILITY),
    },
  })),
});

test("the view opens on all checkouts, and every row names its checkout, a removed one marked removed", async () => {
  const api = books();

  mount(api);
  await waitFor(() => expect(rows()).toHaveLength(11));

  expect(api.watched.map((c) => (c === null ? null : checkoutId(c)))).toEqual(["all"]);
  expect(screen.getByTestId("checkout-picker").textContent).toBe("All checkouts");

  const cookie = within(rowOf("Session cookie is sent without SameSite"));

  expect(cookie.getByTestId("row-checkout").textContent).toBe("fix/session-cookie");
  expect(cookie.getByTestId("checkout-state").textContent).toBe("removed");
  expect(
    within(rowOf("Upload response lacks nosniff")).getByTestId("row-checkout").textContent
  ).toBe("fix/upload-disposition");
  expect(
    within(rowOf("Shared links use ids anyone can guess")).getByTestId("row-checkout").textContent
  ).toBe("workspace directory");
});

test("the picker narrows to one removed worktree, listed under its constellation with its open count", async () => {
  const api = books();

  mount(api);
  await waitFor(() => expect(rows()).toHaveLength(11));

  fireEvent.click(screen.getByTestId("checkout-picker"));
  const menu = await screen.findByTestId("checkout-picker-menu");

  expect(within(menu).getByText("Removed · Harden sign-in")).toBeTruthy();

  const removed = within(menu)
    .getAllByTestId("checkout-option")
    .find((o) => o.textContent?.includes("fix/session-cookie"));

  expect(removed?.textContent).toContain("removed");
  expect(removed?.textContent).toContain("1 open");
  fireEvent.click(removed!);

  await waitFor(() =>
    expect(rows().map((r) => r.querySelector(".text-body")?.textContent)).toEqual([
      "Session cookie is sent without SameSite",
    ])
  );
  expect(checkoutId(api.watched.at(-1)!)).toBe(checkoutId(checkoutOf(SESSION_COOKIE_KEY)));
  expect(screen.getByTestId("checkout-picker").textContent).toBe("Worktree fix/session-cookie");
});

test("dismiss and reopen go to the record's own book, a removed worktree's included", async () => {
  const api = books();

  mount(api);
  await waitFor(() => expect(rows()).toHaveLength(11));
  fireEvent.click(rowOf("Session cookie is sent without SameSite"));

  fireEvent.click(await screen.findByTestId("vulnerability-dismiss"));
  const menu = await screen.findByTestId("vulnerability-dismiss-menu");

  fireEvent.click(within(menu).getByRole("radio", { name: /Won’t fix|Won't fix/ }));
  fireEvent.click(within(menu).getByTestId("vulnerability-dismiss-confirm"));

  await waitFor(() => expect(api.dismissed).toHaveLength(1));
  expect(api.dismissed[0]?.book).toEqual(SESSION_COOKIE_KEY);
  await waitFor(() => expect(rows()).toHaveLength(10));

  // Under Dismissed, the record reopens into the same book.
  fireEvent.click(screen.getByRole("button", { name: /Dismissed/ }));
  fireEvent.click(rowOf("Session cookie is sent without SameSite"));
  fireEvent.click(await screen.findByTestId("vulnerability-reopen"));

  await waitFor(() => expect(api.reopened).toHaveLength(1));
  expect(api.reopened[0]?.book).toEqual(SESSION_COOKIE_KEY);
});

test("a listing in pages fills the picker, and a change's delta updates its book's open count", async () => {
  const api = books({ pageSize: 1 });

  mount(api);
  await waitFor(() => expect(rows()).toHaveLength(11));

  const options = async () => {
    fireEvent.click(screen.getByTestId("checkout-picker"));
    const menu = await screen.findByTestId("checkout-picker-menu");
    const all = within(menu).getAllByTestId("checkout-option");

    fireEvent.keyDown(menu, { key: "Escape" });

    return all;
  };

  const cookie = async () =>
    (await options()).find((o) => o.textContent?.includes("fix/session-cookie"))?.textContent;

  // Four books and a Loop, one per page; part 0 alone holds only the first.
  await waitFor(async () => expect(await options()).toHaveLength(6));
  expect(await cookie()).toContain("1 open");

  fireEvent.click(rowOf("Session cookie is sent without SameSite"));
  fireEvent.click(await screen.findByTestId("vulnerability-dismiss"));
  const menu = await screen.findByTestId("vulnerability-dismiss-menu");

  fireEvent.click(within(menu).getByRole("radio", { name: /Won’t fix|Won't fix/ }));
  fireEvent.click(within(menu).getByTestId("vulnerability-dismiss-confirm"));

  await waitFor(async () => expect(await cookie()).toContain("none open"));
  expect(await options()).toHaveLength(6);
});

/** The picker's entries, read by opening it and closing it again. */
const pickerOptions = async () => {
  fireEvent.click(screen.getByTestId("checkout-picker"));
  const menu = await screen.findByTestId("checkout-picker-menu");

  const all = within(menu)
    .getAllByTestId("checkout-option")
    .map((o) => o.textContent ?? "");

  fireEvent.keyDown(menu, { key: "Escape" });

  return all;
};

test("a snapshot's listing replaces what the picker holds: a canceled loop leaves it, and the rest pages in again", async () => {
  const fixture = booksFixture(NOW);
  const api = fixtureVulnerabilitiesApi(fixture.records, { books: fixture.books, pageSize: 2 });

  mount(api);
  await waitFor(async () => expect(await pickerOptions()).toHaveLength(6));
  expect((await pickerOptions()).some((o) => o.includes("Sign-in security loop"))).toBe(true);

  act(() => api.relist({ ...fixture.books, loops: [] }));

  await waitFor(async () =>
    expect((await pickerOptions()).some((o) => o.includes("Sign-in security loop"))).toBe(false)
  );
  // Books past the first page come back through `next`, not only part 0's page.
  await waitFor(async () => expect(await pickerOptions()).toHaveLength(5));
});

test("the listing is read again on reconnect when the first read failed while the host was away", async () => {
  const base = books({
    pageSize: 1,
    failing: new Map([["all", { code: "Disconnected", message: "Connection closed" }]]),
  });

  let away = true;

  const api = {
    ...base,
    books: (...args: Parameters<typeof base.books>) =>
      away
        ? Promise.resolve({
            ok: false as const,
            error: { code: "Disconnected", message: "Connection closed" },
          })
        : base.books(...args),
  };

  const { store } = mount(api);

  await screen.findByTestId("checkout-picker");

  act(() => {
    away = false;
    store.setState((s) => ({
      hosts: s.hosts.map((h) => ({
        ...h,
        status: { ...h.status, state: "connected" as const, epoch: h.status.epoch + 1 },
      })),
    }));
  });

  await waitFor(async () => expect(await pickerOptions()).toHaveLength(6));
});

test("a loop's entry says how many the lead dismissed; a filter that matches nothing says so", async () => {
  mount(books());
  await waitFor(() => expect(rows()).toHaveLength(11));

  expect((await pickerOptions()).find((o) => o.includes("Sign-in security loop"))).toContain(
    "1 dismissed by the lead"
  );

  fireEvent.click(screen.getByTestId("checkout-picker"));
  const menu = await screen.findByTestId("checkout-picker-menu");

  fireEvent.change(within(menu).getByLabelText("Filter checkouts"), {
    target: { value: "no-such-branch" },
  });
  expect((await within(menu).findByTestId("checkout-none")).textContent).toBe(
    "No checkout matches “no-such-branch”"
  );
});

test("a truncated checkout carries its full name, and a reopened lead dismissal stays in the history, its note wrapping", async () => {
  mount(books());
  await waitFor(() => expect(rows()).toHaveLength(11));

  const cookie = within(rowOf("Session cookie is sent without SameSite")).getByTestId(
    "row-checkout"
  );

  expect(cookie.getAttribute("title")).toBe("fix/session-cookie");
  expect(
    screen.getByTestId("checkout-picker").querySelector("[title]")?.getAttribute("title")
  ).toBe("All checkouts");

  fireEvent.click(rowOf("Token form is cached by the browser"));
  const note = await screen.findByText(/^claude · opus-5\.5 · The refresh handler/);

  expect(note.classList.contains("truncate")).toBe(false);
  expect(screen.getByText("Dismissed as False positive by the lead")).toBeTruthy();
  expect(screen.getByText("Reopened by you")).toBeTruthy();
});

test("a lead's dismissal reads as the lead's, with its reason, note, harness and model, and the user can reopen it", async () => {
  const api = books();

  mount(api);
  await waitFor(() => expect(rows()).toHaveLength(11));
  fireEvent.click(screen.getByRole("button", { name: /Dismissed/ }));
  fireEvent.click(rowOf("Refresh token is written to the debug log"));

  const note = await screen.findByTestId("vulnerability-dismissed");

  expect(within(note).getByText("Dismissed as False positive by the lead")).toBeTruthy();
  expect(note.textContent).toContain("logs only the token's hash");
  expect(within(note).getByTestId("vulnerability-lead-dismissal").textContent).toContain(
    "claude · opus-5.5"
  );
  expect(note.textContent).toContain(
    "The lead of Harden sign-in dismissed it on S9’s proposal. Reopen it and only you can dismiss it again."
  );

  fireEvent.click(within(note).getByTestId("vulnerability-reopen"));
  await waitFor(() => expect(api.reopened[0]?.book).toEqual(SESSION_COOKIE_KEY));
});

test("a lead acting on a proposal from a session no longer known names it mid-sentence in lowercase", async () => {
  const fixture = booksFixture(NOW);

  const vulnerabilities = fixture.records.vulnerabilities.map((v) => {
    const d = v.dismissal;

    if (v.id !== "V-13" || d?.lead == null) return v;

    return patchVulnerability(v, {
      dismissal: new Dismissal({
        reason: d.reason,
        note: d.note,
        by: d.by,
        at: d.at,
        imported: d.imported,
        lead: new LeadDismissal({ lead: d.lead.lead, proposedBy: SessionId.make("s-gone") }),
      }),
    });
  });

  mount(
    fixtureVulnerabilitiesApi({ ...fixture.records, vulnerabilities }, { books: fixture.books })
  );
  await waitFor(() => expect(rows()).toHaveLength(11));
  fireEvent.click(screen.getByRole("button", { name: /Dismissed/ }));
  fireEvent.click(rowOf("Refresh token is written to the debug log"));

  expect((await screen.findByTestId("vulnerability-lead-dismissal")).textContent).toContain(
    "The lead of Harden sign-in dismissed it on an agent’s proposal."
  );
});

test("a book that fails to load keeps the picker and offers all checkouts", async () => {
  mount(
    books({
      failing: new Map([
        [
          checkoutId(checkoutOf(SESSION_COOKIE_KEY)),
          { code: "E-CHECKOUT-UNKNOWN", message: "That checkout isn’t in this workspace" },
        ],
      ]),
    })
  );
  await waitFor(() => expect(rows()).toHaveLength(11));
  await pick("fix/session-cookie");

  const failed = await screen.findByTestId("vulnerabilities-unavailable");

  expect(failed.textContent).toContain("That checkout isn’t in this workspace");
  expect(screen.getByTestId("checkout-picker").textContent).toBe("Worktree fix/session-cookie");

  fireEvent.click(within(failed).getByRole("button", { name: "Show all checkouts" }));
  await waitFor(() => expect(rows()).toHaveLength(11));
});

/** Holds snapshot parts after the first until released, as a slow Host sends them. */
const parkingParts = (base: ReturnType<typeof books>) => {
  const parked: Array<() => void> = [];

  const api = {
    ...base,
    watch: (...[at, checkout, on]: Parameters<typeof base.watch>) =>
      base.watch(at, checkout, {
        ...on,
        next: (item) => {
          if ("part" in item && item.part !== undefined && item.part.index > 0)
            parked.push(() => on.next(item));
          else on.next(item);
        },
      }),
  };

  const release = (count = parked.length) =>
    act(() => {
      for (const send of parked.splice(0, count)) send();
    });

  return { api, release };
};

test("a snapshot in parts fills the list as each part arrives, and says it is still reading", async () => {
  const { api, release } = parkingParts(books({ partSize: 4 }));

  mount(api);
  await waitFor(() => expect(screen.getByText(/· reading more/)).toBeTruthy());

  // The Open records of each part of four: 4, 3, 1, then 3.
  for (const held of [4, 7, 8]) {
    expect(rows()).toHaveLength(held);
    expect(screen.getByText(/· reading more/)).toBeTruthy();
    release(1);
  }

  expect(rows()).toHaveLength(11);
  expect(screen.queryByText(/· reading more/)).toBeNull();
});

test("a link to a record in a later snapshot part waits for it instead of calling it missing", async () => {
  const { api, release } = parkingParts(books({ partSize: 4 }));

  updateView(AT, { focus: VulnerabilityId.make("V-16") });
  mount(api);
  await waitFor(() => expect(screen.getByText(/· reading more/)).toBeTruthy());
  expect(screen.queryByTestId("vulnerability-missing")).toBeNull();

  release();
  await waitFor(() =>
    expect(screen.getByTestId("vulnerability-detail").querySelector("h2")?.textContent).toBe(
      "Token form is cached by the browser"
    )
  );
  expect(screen.queryByTestId("vulnerability-missing")).toBeNull();
});

test("a late item from a superseded selection's watch is dropped", async () => {
  const base = books();
  const opened: Array<Parameters<typeof base.watch>[2]> = [];

  const api = {
    ...base,
    watch: (...[at, checkout, on]: Parameters<typeof base.watch>) => {
      opened.push(on);

      return base.watch(at, checkout, on);
    },
  };

  mount(api);
  await waitFor(() => expect(rows()).toHaveLength(11));
  await pick("fix/session-cookie");
  await waitFor(() => expect(rows()).toHaveLength(1));

  // The all-checkouts watch answers after the user moved on: the view keeps the one book.
  act(() =>
    opened[0]?.next(
      VulnerabilityFeedItem.cases.Snapshot.make({
        list: new VulnerabilityList({ vulnerabilities: fixtureVulnerabilities(NOW), sweeps: [] }),
        part: { index: 0, remaining: 0 },
      })
    )
  );
  expect(rows()).toHaveLength(1);
});

test("the status bar says which harnesses a lead can dismiss on (ENG-1640)", async () => {
  mount(books());
  await waitFor(() => expect(rows().length).toBeGreaterThan(0));

  expect(screen.getByTestId("vulnerabilities-status").textContent).toContain(
    "You, or a lead on Claude Code, Codex or OpenCode, can dismiss · agents can propose"
  );
});

test("a daemon without books watches the workspace directory as before, with no picker and no checkout on rows", async () => {
  const api = books();

  mount(api, null, withoutBooks);
  await waitFor(() => expect(rows().length).toBeGreaterThan(0));

  expect(api.watched).toEqual([null]);
  expect(screen.queryByTestId("checkout-picker")).toBeNull();
  expect(screen.queryAllByTestId("row-checkout")).toHaveLength(0);
  expect(screen.getByTestId("vulnerabilities-status").textContent).toContain(
    "Only you can dismiss"
  );
});

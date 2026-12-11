/** 03-4: the staged edits' footer, the remote confirm and closing a tab with edits, through the real tab. */
import { DataEditConflict, DataSource, DataWriteResult } from "@polaris/protocol";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "bun:test";
import { Schema } from "effect";
import type { IpcError } from "../../../../../../shared/api.ts";
import type { CommitEditsInput, DataApi, Snapshots } from "../../../data/api.ts";
import { cellOf } from "../../../grid/value.ts";
import { openTable } from "../../../model/store.ts";
import { fixtureDataApi } from "../../../preview/fixtureApi.ts";
import { FIXTURE_INVOICES, FIXTURE_SOURCES } from "../../../preview/fixtures.ts";
import { setTableView } from "../state.ts";
import { undoEdit } from "./store.ts";
import {
  at,
  editCell,
  footer,
  INVOICES,
  installGridHarness,
  loaded,
  mount,
  tabOn,
} from "./edits.testing.tsx";

installGridHarness();

type Answer = (input: CommitEditsInput) => ReturnType<NonNullable<DataApi["commitEdits"]>>;

const OK: Answer = async (input) => ({
  ok: true,
  value: new DataWriteResult({ queryId: "q", affected: input.edits.length, elapsedMs: 2 }),
});

/** A fixture Host whose sources can be re-listed mid-test, answering each commit with `answer`. */
const live = (answer: Answer = OK) => {
  let now: ReadonlyArray<DataSource> = FIXTURE_SOURCES;
  const watchers = new Set<Snapshots<DataSource>>();
  const sent: Array<CommitEditsInput> = [];

  const api: DataApi = {
    ...fixtureDataApi(),
    watchSources: (_at, on) => {
      const timer = setTimeout(() => {
        watchers.add(on);
        on.next(now);
      }, 0);

      return () => {
        clearTimeout(timer);
        watchers.delete(on);
      };
    },
    commitEdits: (_at, input) => {
      sent.push(input);

      return answer(input);
    },
  };

  const relist = (next: ReadonlyArray<DataSource>) =>
    act(async () => {
      now = next;

      for (const on of watchers) on.next(next);
    });

  return { api, sent, relist };
};

const withSource = (name: string, patch: Partial<Schema.Codec.Encoded<typeof DataSource>>) =>
  FIXTURE_SOURCES.map((s) =>
    s.name === name ? new DataSource({ ...Schema.encodeSync(DataSource)(s), ...patch }) : s
  );

/** A commit held until `land` lets it answer. */
const held = (answer: Answer = OK) => {
  let land = () => {};

  const gate = new Promise<void>((resolve) => (land = resolve));

  const host = live(async (input) => {
    await gate;

    return answer(input);
  });

  return { ...host, land: () => act(async () => land()) };
};

const FAILED: IpcError = {
  code: "E-DATA-TIMEOUT",
  message: "The statement timed out",
  fix: "Try again when the database is less busy.",
};

const idOf = (row: number) => cellOf(FIXTURE_INVOICES[row]?.[0]).raw ?? "";

const commit = () => act(async () => void fireEvent.click(screen.getByTestId("data-commit")));

test("traced: a table that turns read-only after a commit says why, not 'Committed'", async () => {
  const { api, relist } = live();

  mount(api);
  await loaded();
  editCell(0, 1, "INV-9999");
  await commit();
  expect(footer()).toContain("Committed 1 change");

  await relist(withSource("app", { writes: "off" }));
  await waitFor(() =>
    expect(screen.getByTestId("data-read-only").textContent).toStartWith(
      "Read-only · Writes are off for this data source"
    )
  );
  expect(footer()).not.toContain("Committed");
});

test("a remote confirm whose source stops being remote closes, and doesn't open again by itself", async () => {
  const { api, sent, relist } = live();

  mount(api, tabOn("ledger"));
  await loaded();
  editCell(0, 1, "INV-9998");
  editCell(1, 1, "INV-9997");
  fireEvent.click(screen.getByTestId("data-commit"));
  await screen.findByTestId("data-confirm-commit");

  // Re-listed as local: no confirm is due, so the card goes.
  await relist(withSource("ledger", { locality: "local" }));
  await waitFor(() => expect(screen.queryByTestId("data-confirm-commit")).toBeNull());

  await relist(FIXTURE_SOURCES);
  await waitFor(() => expect(footer()).toContain("2 changes staged"));
  expect(screen.queryByTestId("data-confirm-commit")).toBeNull();
  expect(sent).toHaveLength(0);
});

test("only gone rows staged: the footer still shows them with Discard, never 'Committed'", async () => {
  const gone: Answer = async () => ({
    ok: false,
    error: {
      code: "E-DATA-CONFLICT",
      message: "Some staged rows no longer exist. Nothing was written.",
      fix: "Drop each, then commit again.",
      conflicts: [DataEditConflict.cases.Missing.make({ key: [idOf(1)] })],
    },
  });

  let answer = OK;
  const { api } = live((input) => answer(input));

  mount(api);
  await loaded();
  editCell(0, 1, "INV-9999");
  await commit();
  expect(footer()).toContain("Committed 1 change");

  answer = gone;
  editCell(1, 1, "INV-9998");
  await commit();

  expect(footer()).not.toContain("Committed");
  expect(screen.getByTestId("data-staged").textContent).toContain("1 change staged");
  expect(screen.getByTestId("data-discard")).toBeTruthy();
  expect(screen.getByTestId("data-commit").hasAttribute("disabled")).toBe(true);
});

test("closing during a commit that fails says the commit failed before asking to discard", async () => {
  const { api, land } = held(async () => ({ ok: false, error: FAILED }));

  act(() => openTable("app", INVOICES, at));
  mount(api, tabOn("app"), "strip");
  await loaded();
  editCell(0, 1, "INV-9999");
  fireEvent.click(screen.getByTestId("data-commit"));
  fireEvent.click(screen.getByLabelText("Close invoices"));
  expect((await screen.findByTestId("data-close-staged")).textContent).toContain("Committing");

  await land();
  const dialog = await screen.findByTestId("data-close-discard");

  expect(dialog).toBeTruthy();
  expect(screen.getByTestId("data-close-staged").textContent).toContain(
    "The commit failed: The commit took too long and was rolled back."
  );
});

test("closing during a commit that leaves hidden rows staged says what was committed", async () => {
  const { api, land } = held();

  act(() => openTable("app", INVOICES, at));
  mount(api, tabOn("app"), "strip");
  await loaded();
  editCell(0, 1, "INV-9999");
  editCell(1, 1, "INV-9998");
  act(() => setTableView(at, tabOn("app").id, { filter: `id = '${idOf(0)}'` }));
  await waitFor(() => expect(footer()).toContain("1 row ·"));

  fireEvent.click(screen.getByTestId("data-commit"));
  fireEvent.click(screen.getByLabelText("Close invoices"));
  await screen.findByTestId("data-close-staged");

  await land();
  await screen.findByTestId("data-close-discard");
  expect(screen.getByTestId("data-close-staged").textContent).toContain(
    "Committed 1 change · 1 row. 1 change · 1 row isn't committed."
  );
});

test("a close asked, then Data mode left, doesn't ask again when Data mode comes back", async () => {
  const { api } = live();

  act(() => openTable("app", INVOICES, at));
  mount(api, tabOn("app"), "strip");
  await loaded();
  editCell(0, 1, "INV-9999");
  fireEvent.click(screen.getByLabelText("Close invoices"));
  await screen.findByTestId("data-close-staged");

  // Leaving Data mode by keyboard unmounts the strip and its dialog without answering it.
  cleanup();
  mount(api, tabOn("app"), "strip");
  await loaded();
  expect(screen.queryByTestId("data-close-staged")).toBeNull();
});

test("03-4: closing during a commit that hits a conflict names the conflict before asking to discard", async () => {
  const { api, land } = held(async (input) => ({
    ok: false,
    error: {
      code: "E-DATA-CONFLICT",
      message: "Some staged cells changed",
      fix: "Overwrite or drop each conflict.",
      conflicts: input.edits.map((e) =>
        DataEditConflict.cases.Changed.make({ key: e.key, column: e.column, value: "INV-0001" })
      ),
    },
  }));

  act(() => openTable("app", INVOICES, at));
  mount(api, tabOn("app"), "strip");
  await loaded();
  editCell(0, 1, "INV-9999");
  fireEvent.click(screen.getByTestId("data-commit"));
  fireEvent.click(screen.getByLabelText("Close invoices"));
  await screen.findByTestId("data-close-staged");

  await land();
  await screen.findByTestId("data-close-discard");
  expect(screen.getByTestId("data-close-staged").textContent).toContain(
    "The database changed 1 staged cell since you staged it: overwrite or drop it under the table to commit. 1 change · 1 row isn't committed."
  );
});

test("03-4: a commit whose call to the Host rejects says so, and Discard and Commit work again", async () => {
  const { api } = live(() => Promise.reject(new Error("IPC channel closed")));

  mount(api);
  await loaded();
  editCell(0, 1, "INV-9999");
  await commit();
  expect(screen.getByTestId("data-commit-error").textContent).toContain(
    "Polaris couldn't reach the Host: IPC channel closed"
  );
  expect(screen.getByTestId("data-discard").hasAttribute("disabled")).toBe(false);
  expect(screen.getByTestId("data-commit").hasAttribute("disabled")).toBe(false);
});

test("03-4: a remote confirm closes when an undo leaves one row to send, and nothing is sent", async () => {
  const { api, sent } = live();

  mount(api, tabOn("ledger"));
  await loaded();
  editCell(0, 1, "INV-9998");
  editCell(1, 1, "INV-9997");
  fireEvent.click(screen.getByTestId("data-commit"));
  await screen.findByTestId("data-confirm-commit");

  act(() => undoEdit(at, tabOn("ledger").id));
  await waitFor(() => expect(screen.queryByTestId("data-confirm-commit")).toBeNull());
  expect(sent).toHaveLength(0);
  expect(footer()).toContain("1 change staged");
});

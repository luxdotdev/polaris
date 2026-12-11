import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { CommitState } from "./commitFlow.ts";
import { CloseView, closeOf, confirmOf, Footer, footerOf } from "./views.ts";

const NONE = { changes: 0, rows: 0 };

const ONE = { changes: 1, rows: 1 };

const TWO = { changes: 2, rows: 2 };

const ERROR = { code: "E-DATA-SQL", message: "duplicate key", fix: "Choose another value." };

const COMMITS: ReadonlyArray<CommitState> = [
  { status: "idle" },
  { status: "confirming" },
  { status: "committing" },
  { status: "failed", error: ERROR },
  { status: "committed", count: TWO },
];

const FOOTERS = {
  commit: COMMITS,
  readOnly: [null, "Writes are off for this data source"],
  staged: [NONE, ONE, TWO],
  send: [NONE, ONE, TWO],
  changed: [0, 1],
  target: [false, true],
};

/** Only combinations a tab can be in: what is sent is part of what is staged. */
const possible = (input: { readonly staged: typeof ONE; readonly send: typeof ONE }) =>
  input.send.changes <= input.staged.changes;

test("'Committed' shows exactly when nothing is staged, the table isn't read-only, and the last commit landed", () => {
  forEveryCombination(FOOTERS, (input) => {
    if (!possible(input)) return;

    expect(Footer.$is("Committed")(footerOf(input))).toBe(
      input.staged.changes === 0 && input.readOnly === null && input.commit.status === "committed"
    );
  });
});

test("a read-only table says why whenever nothing is staged, whatever the last commit did", () => {
  forEveryCombination(FOOTERS, (input) => {
    if (!possible(input)) return;

    if (input.staged.changes === 0 && input.readOnly !== null)
      expect(footerOf(input)).toEqual(Footer.ReadOnly({ reason: input.readOnly }));
  });
});

test("anything staged shows with Discard, and Commit is on exactly when a commit would send it now", () => {
  forEveryCombination(FOOTERS, (input) => {
    if (!possible(input)) return;
    const footer = footerOf(input);

    expect(Footer.$is("Staged")(footer)).toBe(input.staged.changes > 0);

    if (!Footer.$is("Staged")(footer)) return;

    expect(footer.hold === null).toBe(
      input.commit.status !== "committing" &&
        input.changed === 0 &&
        input.send.changes > 0 &&
        input.target
    );
    expect(footer.count).toEqual(input.send.changes > 0 ? input.send : input.staged);
  });
});

test("the remote confirm shows only while confirming a remote target, and is cancelled when that goes", () => {
  forEveryCombination(
    { commit: COMMITS.map((c) => c.status), remote: [false, true] },
    ({ commit, remote }) => {
      const confirm = confirmOf(commit, remote);

      expect(confirm === "shown").toBe(commit === "confirming" && remote);
      expect(confirm === "lost").toBe(commit === "confirming" && !remote);
    }
  );
});

const CLOSES = { asked: [false, true], commit: COMMITS, staged: [NONE, ONE] };

test("the close dialog asks to discard exactly when asked, no commit is on its way and edits are left", () => {
  forEveryCombination(CLOSES, (input) => {
    const view = closeOf(input);

    expect(CloseView.$is("Discard")(view)).toBe(
      input.asked && input.commit.status !== "committing" && input.staged.changes > 0
    );
    expect(CloseView.$is("Committing")(view)).toBe(
      input.asked && input.commit.status === "committing"
    );
  });
});

test("a discard after a commit says what that commit did: its error, or what it wrote", () => {
  forEveryCombination(CLOSES, (input) => {
    const view = closeOf(input);

    if (!CloseView.$is("Discard")(view)) return;

    expect(view.failed).toBe(input.commit.status === "failed" ? ERROR : null);
    expect(view.committed).toEqual(input.commit.status === "committed" ? TWO : null);
  });
});

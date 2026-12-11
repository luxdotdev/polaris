import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { CellPanel, cellPanelOf, OpenPanel } from "./cellPanel.ts";
import type { LaidColumn } from "./columns.ts";

const AT = { row: 4, col: 2 };

const COLUMN: LaidColumn = { name: "status", type: "text", width: 120, numeric: false };

const EVERY = {
  open: [
    OpenPanel.None(),
    OpenPanel.Inspecting({ at: AT, note: null }),
    OpenPanel.Inspecting({ at: AT, note: "Read-only" }),
    OpenPanel.Editing({ at: AT, editable: { kind: "text", nullable: true }, typed: null }),
    OpenPanel.Editing({ at: AT, editable: { kind: "text", nullable: false }, typed: "paid" }),
  ],
  sameSubject: [false, true],
  column: [null, COLUMN],
  row: [false, true],
  editing: [false, true],
  editable: [false, true],
};

test("the inspector shows exactly when it was opened over these rows, on a column still there", () => {
  forEveryCombination(EVERY, (input) => {
    const shown = CellPanel.$is("Inspector")(cellPanelOf(input));

    expect(shown).toBe(
      OpenPanel.$is("Inspecting")(input.open) &&
        input.sameSubject &&
        input.column !== null &&
        input.row
    );
  });
});

test("the editor shows exactly when it was opened over these rows and the cell still edits", () => {
  forEveryCombination(EVERY, (input) => {
    const shown = CellPanel.$is("Editor")(cellPanelOf(input));

    expect(shown).toBe(
      OpenPanel.$is("Editing")(input.open) &&
        input.sameSubject &&
        input.column !== null &&
        input.row &&
        input.editing &&
        input.editable
    );
  });
});

test("whatever shows is the cell that was opened, on its own column", () => {
  forEveryCombination(EVERY, (input) => {
    const panel = cellPanelOf(input);

    if (!CellPanel.$is("Grid")(panel)) {
      expect(panel.at).toBe(AT);
      expect(panel.column).toBe(COLUMN);
    }
  });
});

test("the panel keeps what was opened with it: the inspector's note, the editor's draft and kind", () => {
  forEveryCombination(EVERY, (input) => {
    const panel = cellPanelOf(input);

    CellPanel.$match(panel, {
      Grid: () => undefined,
      Inspector: ({ note }) => {
        if (!OpenPanel.$is("Inspecting")(input.open)) throw new Error("an inspector nobody opened");
        expect(note).toBe(input.open.note);
      },
      Editor: ({ editable, typed }) => {
        if (!OpenPanel.$is("Editing")(input.open)) throw new Error("an editor nobody opened");
        expect([editable, typed]).toEqual([input.open.editable, input.open.typed]);
      },
    });
  });
});

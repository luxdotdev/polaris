/**
 * The grid's cell panel (03-3, ADR 0145): the inspector or the editor the user opened, shown only
 * over the rows it was opened on, on a column that is still there, and an editor only while the
 * cell still edits.
 */
import { Data } from "effect";
import type { LaidColumn } from "./columns.ts";
import type { Editable } from "./editors.ts";
import type { CellAt } from "./selection.ts";

/** What the user opened: one at a time, so the inspector and the editor never both hold a cell. */
export type OpenPanel = Data.TaggedEnum<{
  None: Record<never, never>;
  Inspecting: { readonly at: CellAt; readonly note: string | null };
  Editing: { readonly at: CellAt; readonly editable: Editable; readonly typed: string | null };
}>;

export const OpenPanel = Data.taggedEnum<OpenPanel>();

export type CellPanel = Data.TaggedEnum<{
  Grid: Record<never, never>;
  Inspector: { readonly at: CellAt; readonly note: string | null; readonly column: LaidColumn };
  Editor: {
    readonly at: CellAt;
    readonly editable: Editable;
    readonly typed: string | null;
    readonly column: LaidColumn;
  };
}>;

export const CellPanel = Data.taggedEnum<CellPanel>();

export interface CellPanelInput {
  readonly open: OpenPanel;
  /** The rows are the ones the panel was opened on (same table, filter and query). */
  readonly sameSubject: boolean;
  /** The panel's column, null when the grid's columns no longer reach it. */
  readonly column: LaidColumn | null;
  /** The panel's row is still among the rows (a shorter read leaves it behind). */
  readonly row: boolean;
  /** The grid edits at all (a Table tab, not a SQL result). */
  readonly editing: boolean;
  /** The edited cell still edits (not read-only, not mid-commit). */
  readonly editable: boolean;
}

export const cellPanelOf = (input: CellPanelInput): CellPanel => {
  const { column } = input;

  if (!input.sameSubject || column === null || !input.row) return CellPanel.Grid();

  return OpenPanel.$match(input.open, {
    None: () => CellPanel.Grid(),
    Inspecting: ({ at, note }) => CellPanel.Inspector({ at, note, column }),
    Editing: ({ at, editable, typed }) =>
      input.editing && input.editable
        ? CellPanel.Editor({ at, editable, typed, column })
        : CellPanel.Grid(),
  });
};

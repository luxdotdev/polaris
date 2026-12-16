/**
 * The Tasks sheet's list (Q36 = C, ENG-1691): the rail's rows in the Desktop App's declared order,
 * under a pinned Needs you group holding every Task that needs the user, each listed once. Pure.
 */
import type { ConstellationView, RailRow, TaskRow } from "../model.ts";

/** The pinned group's header: "Needs you", with how many Tasks it holds. */
export interface NeedsYouRow {
  readonly kind: "needs-you";
  readonly count: number;
}

export type SheetRow = NeedsYouRow | RailRow;

/** Asks before handed claims, as the Output tab's chip ranks them (`attentionOf`), then failed verdicts. */
const rankOf = (row: TaskRow): number => {
  if (row.handed === null && row.tone === "needs-you") return 0;

  return row.handed === null ? 2 : 1;
};

/** A Task needs the user when it asks them, hands them a claim, or a verdict of theirs failed. */
const needsYou = (row: TaskRow, failed: (row: TaskRow) => boolean): boolean =>
  row.tone === "needs-you" || row.handed !== null || failed(row);

/** An open group whose Tasks all moved up into Needs you has nothing left to head. */
const withoutEmptyGroups = (rows: ReadonlyArray<RailRow>): ReadonlyArray<RailRow> =>
  rows.filter((row, i) => {
    if (row.kind !== "group" || !row.open) return true;
    const next = rows[i + 1];

    return next !== undefined && next.kind === "task";
  });

export const sheetRows = (
  view: Pick<ConstellationView, "rows" | "tasks">,
  failed: (row: TaskRow) => boolean
): ReadonlyArray<SheetRow> => {
  // Every Task, folded groups included, so a Task that needs you shows even when its group is shut.
  // A stable sort keeps declared order within a rank (Hermes has no `toSorted`, ENG-591).
  const pinned = [...view.tasks.filter((row) => needsYou(row, failed))]
    .sort((a, b) => rankOf(a) - rankOf(b))
    .map((row) => ({ ...row, depth: 0, also: [] }));

  if (pinned.length === 0) return view.rows;
  const moved = new Set(pinned.map((row) => row.id));
  const rest = view.rows.filter((row) => row.kind === "group" || !moved.has(row.id));

  return [{ kind: "needs-you", count: pinned.length }, ...pinned, ...withoutEmptyGroups(rest)];
};

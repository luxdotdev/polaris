/**
 * The drill-in's rows as the list's keys see them (DESIGN.md, Mission Control: Drill-in): which
 * rows take focus, what ↵ and ←→ do on each, and where focus lands on the way in.
 */
import type { RailRow, TaskRow } from "../../../constellation/model/index.ts";

export type DrillRow = Extract<RailRow, { readonly kind: "task" | "parent" | "group" | "waiting" }>;

export const isDrillRow = (row: RailRow): row is DrillRow =>
  row.kind === "task" || row.kind === "parent" || row.kind === "group" || row.kind === "waiting";

/** The focus ids, in key order. */
export const drillIds = (rows: ReadonlyArray<RailRow>): ReadonlyArray<string> =>
  rows.flatMap((row) => (isDrillRow(row) ? [row.key] : []));

export type DrillAction =
  | { readonly kind: "toggle"; readonly fold: string; readonly open: boolean }
  | { readonly kind: "open-task"; readonly row: TaskRow }
  | { readonly kind: "select"; readonly key: string };

type Foldable = Exclude<DrillRow, TaskRow>;

const foldOf = (row: Foldable) => (row.kind === "parent" ? row.fold : row.group);

/** A waiting line only opens: once open it is gone, its Tasks in its place. */
const isOpen = (row: Foldable) => row.kind !== "waiting" && row.open;

/** ↵ on a row: a group, parent or waiting line opens or folds, a Task opens. */
export const drillEnter = (row: DrillRow): DrillAction =>
  row.kind === "task"
    ? { kind: "open-task", row }
    : { kind: "toggle", fold: foldOf(row), open: !isOpen(row) };

const depthOf = (row: RailRow | undefined) =>
  row?.kind === "task" || row?.kind === "parent" ? row.tree.depth : 0;

/** The row a nested Task or parent hangs under: the nearest group, or a shallower row above. */
const above = (rows: ReadonlyArray<RailRow>, row: DrillRow): DrillAction | null => {
  const depth = depthOf(row);

  if (depth === 0) return null;

  for (let i = rows.indexOf(row) - 1; i >= 0; i--) {
    const up = rows[i];

    if (up?.kind === "group" || (up !== undefined && depthOf(up) > 0 && depthOf(up) < depth))
      return { kind: "select", key: up.key };
  }

  return null;
};

/**
 * → opens a folded group, parent or waiting line, ← folds an open one; ← from a nested row
 * selects the row it hangs under, as on the tab's rail.
 */
export const drillArrow = (
  rows: ReadonlyArray<RailRow>,
  row: DrillRow,
  key: "ArrowLeft" | "ArrowRight"
): DrillAction | null => {
  const open = key === "ArrowRight";

  if (row.kind !== "task" && isOpen(row) !== open)
    return { kind: "toggle", fold: foldOf(row), open };

  return open ? null : above(rows, row);
};

/** On the way in: the nested worker's Task when Tab came from one, else the first row. */
export const drillFocus = (ids: ReadonlyArray<string>, taskId: string | null): string | null => {
  const wanted = taskId === null ? null : `task:${taskId}`;

  return wanted !== null && ids.includes(wanted) ? wanted : (ids[0] ?? null);
};

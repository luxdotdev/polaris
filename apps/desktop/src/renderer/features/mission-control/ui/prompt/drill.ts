/**
 * The drill-in's rows as the list's keys see them (DESIGN.md, Mission Control: Drill-in): which
 * rows take focus, what ↵ and ←→ do on each, and where focus lands on the way in.
 */
import type { RailRow, TaskRow } from "../../../constellation/model/index.ts";

export type DrillRow = Extract<RailRow, { readonly kind: "task" | "parent" | "group" }>;

export const isDrillRow = (row: RailRow): row is DrillRow =>
  row.kind === "task" || row.kind === "parent" || row.kind === "group";

/** The focus ids, in key order. */
export const drillIds = (rows: ReadonlyArray<RailRow>): ReadonlyArray<string> =>
  rows.flatMap((row) => (isDrillRow(row) ? [row.key] : []));

export type DrillAction =
  | { readonly kind: "toggle"; readonly fold: string; readonly open: boolean }
  | { readonly kind: "open-task"; readonly row: TaskRow };

const foldOf = (row: Exclude<DrillRow, TaskRow>) => (row.kind === "group" ? row.group : row.fold);

/** ↵ on a row: a group or parent opens or folds, a Task opens. */
export const drillEnter = (row: DrillRow): DrillAction =>
  row.kind === "task"
    ? { kind: "open-task", row }
    : { kind: "toggle", fold: foldOf(row), open: !row.open };

/** → opens a folded group or parent, ← folds an open one, as on the tab's rail. */
export const drillArrow = (row: DrillRow, key: "ArrowLeft" | "ArrowRight"): DrillAction | null => {
  if (row.kind === "task") return null;
  const open = key === "ArrowRight";

  return row.open === open ? null : { kind: "toggle", fold: foldOf(row), open };
};

/** On the way in: the nested worker's Task when Tab came from one, else the first row. */
export const drillFocus = (ids: ReadonlyArray<string>, taskId: string | null): string | null => {
  const wanted = taskId === null ? null : `task:${taskId}`;

  return wanted !== null && ids.includes(wanted) ? wanted : (ids[0] ?? null);
};

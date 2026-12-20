/**
 * A folded Lead thread's constellation in one line (Paper MR-2a; ENG-1660): "Working · Mobile
 * redesign 5/12 ●", and the Tasks sheet it opens: its detents and summary (MR-2b, MR-2c). Pure.
 */
import type { Detent } from "../../sheet/detents.ts";
import type { HeaderLine } from "../../thread/rows.ts";
import { type ConstellationSource, constellationView, type TaskRow } from "../model.ts";

/** The sheet the subtitle opens: medium on the chart and first Tasks, large on the full list. */
export const TASKS_SHEET_DETENTS: readonly Detent[] = ["medium", "large"];

export interface LeadProgress {
  readonly name: string;
  /** "5/12": accepted of the Tasks that count (canceled and lost ones left out). */
  readonly progress: string;
  readonly accepted: number;
  readonly total: number;
  readonly working: number;
  /** Tasks waiting on the user: a claim handed up, or a question for them. */
  readonly needsYou: number;
}

/** Every task row, with every group opened so none is folded away. */
const taskRows = (source: ConstellationSource, now: number): ReadonlyArray<TaskRow> => {
  const groups = source.constellation.tasks.flatMap((t) => (t.group == null ? [] : [t.group]));
  const open = new Map(groups.map((g) => [g, true]));

  return constellationView(source, now, open).rows.filter((r): r is TaskRow => r.kind === "task");
};

export const leadProgress = (source: ConstellationSource, now: number): LeadProgress => {
  const view = constellationView(source, now);
  const rows = taskRows(source, now);
  const { done, total, segments } = view.bar;

  return {
    name: view.name,
    progress: `${done}/${total}`,
    accepted: done,
    total,
    working: segments.filter((tone) => tone === "working").length,
    needsYou: rows.filter((r) => r.tone === "needs-you" || r.handed !== null).length,
  };
};

/** "5 of 12 accepted · 2 working · $4.82 · 1h 12m": the sheet's line under the name (MR-2b). */
export const tasksSummary = (progress: LeadProgress, chip: string): string =>
  [
    `${progress.accepted} of ${progress.total} accepted`,
    progress.working === 0 ? null : `${progress.working} working`,
    chip,
  ]
    .filter((part) => part !== null && part !== "")
    .join(" · ");

/**
 * The Lead's subtitle as shown and announced: while the Host is away the counts are the last ones
 * known, so "as of 11:42" rides with the state and is said first after it (MX-AV, ENG-550).
 */
export const leadLine = (line: HeaderLine, progress: LeadProgress) => {
  const asOf = line.asOf === null ? null : `as of ${line.asOf}`;
  const needs = progress.needsYou === 0 ? "" : `, ${progress.needsYou} needs you`;
  const counts = `${progress.name}, ${progress.accepted} of ${progress.total} accepted${needs}`;

  return {
    state: line.state,
    asOf,
    label: `${asOf === null ? line.state : `${line.state}, ${asOf}`}. ${counts}. Tasks`,
  };
};

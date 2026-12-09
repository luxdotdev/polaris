/**
 * Tab into a Lead: its Tasks as the tab's rail tree (groups, nested parents, Loops with their
 * stepper, exit condition and reading), folded when large; a query lists matches flat.
 */
import {
  type ConstellationRecord,
  type ConstellationView,
  type RailRow,
  TRUNK,
  type TaskRow,
} from "../../constellation/model/index.ts";
import { railOf, recordOf, type Sessions } from "./rail.ts";

export interface DrillInOptions {
  readonly query?: string;
  /** Groups and parents the user opened or folded (the rail's fold keys). */
  readonly folds?: ReadonlyMap<string, boolean>;
  /** The Round each Loop's stepper shows. */
  readonly rounds?: ReadonlyMap<string, number>;
}

export interface DrillIn {
  readonly rows: ReadonlyArray<RailRow>;
  /** True while a query filters: rows are matching Tasks only, side by side. */
  readonly flat: boolean;
  /** Past the tab's large size: groups and parents start folded unless they need you. */
  readonly large: boolean;
}

const asFlat = (row: TaskRow): TaskRow => ({ ...row, nested: false, tree: TRUNK });

export const drillIn = (
  view: ConstellationView | ConstellationRecord,
  sessions: Sessions,
  options: DrillInOptions = {}
): DrillIn => {
  const query = options.query?.trim() ?? "";

  const rail = railOf(recordOf(view), sessions, {
    folds: options.folds ?? new Map(),
    filter: "all",
    query,
    rounds: options.rounds ?? new Map(),
  });

  if (query === "") return { rows: rail.rows, flat: false, large: rail.large };

  const rows = rail.rows.flatMap((row) => (row.kind === "task" ? [asFlat(row)] : []));

  return { rows, flat: true, large: rail.large };
};

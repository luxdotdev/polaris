/**
 * Which result columns of a read may carry a credential their names don't show, from its SQL alone:
 * every table is suspect, so it hides more than the read path's own check (`readVisibility.ts`).
 */
import { hiddenColumns as hiddenOf } from "../../data/readVisibility.ts";

export const hiddenColumns = (sql: string, names: ReadonlyArray<string>): ReadonlyArray<boolean> =>
  hiddenOf(
    sql,
    names.map((name) => ({ name })),
    sql.includes("`") ? { engine: "mysql", sqlMode: "" } : { engine: "postgres" }
  );

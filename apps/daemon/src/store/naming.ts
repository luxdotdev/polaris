import { TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { ServiceError } from "../services.ts";
import { storeRead } from "./errors.ts";

/** Which Turns to read, as of a sequence. */
export interface TurnsUpTo {
  readonly turnIds: ReadonlyArray<TurnId>;
  readonly upTo: number;
}

/**
 * A GLOB finding an item's JSON that names `path`, or something in it: not `app` in `app.worktrees`.
 */
export const namingGlob = (path: string): string => {
  const text = JSON.stringify(path).slice(1, -1);

  return `*${text.replaceAll(/[*?[]/g, "[$&]")}[^A-Za-z0-9_.-]*`;
};

/**
 * The part of an item's JSON that says where it wrote: a command up to its output, which holds most
 * of the store's text and names paths it only read; a file tool's change; nothing of any other.
 */
export const WRITTEN_WHERE = `CASE
  WHEN data GLOB '{"_tag":"CommandExecution"*' THEN substr(data, 1, instr(data, '"output":"'))
  WHEN data GLOB '{"_tag":"FileChange"*' THEN data
  ELSE '' END`;

/** The Turns with an item that names one of `paths` (`EventStore.turnsNaming`). */
export const turnsNaming = (
  sql: SqlClient,
  options: TurnsUpTo & { readonly paths: ReadonlyArray<string> }
): Effect.Effect<ReadonlyArray<TurnId>, ServiceError> =>
  Effect.gen(function* () {
    if (options.turnIds.length === 0 || options.paths.length === 0) return [];
    const where = sql.literal(WRITTEN_WHERE);
    const named = sql.or(options.paths.map((path) => sql`${where} GLOB ${namingGlob(path)}`));

    const rows = yield* sql<{ turn_id: string }>`
      SELECT DISTINCT turn_id FROM turn_items
      WHERE turn_id IN ${sql.in(options.turnIds)} AND sequence <= ${options.upTo} AND ${named}`;

    return rows.map((row) => TurnId.make(row.turn_id));
  }).pipe(storeRead("search turn items", "EventStore.turnsNaming"));

export type TurnsNaming = (
  options: Parameters<typeof turnsNaming>[1]
) => ReturnType<typeof turnsNaming>;

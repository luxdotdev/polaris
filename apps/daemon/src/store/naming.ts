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

/** `text` as it reads inside an item's JSON, its quotes and backslashes escaped. */
export const inJson = (text: string): string => JSON.stringify(text.normalize("NFC")).slice(1, -1);

/** GLOB text matching `text` in an item's JSON; an accent, composed or not, matches anything. */
const literal = (text: string, foldCase: boolean): string => {
  const glob = inJson(text)
    .replaceAll(/[*?[]/g, "[$&]")
    .replaceAll(/[^\p{ASCII}]+/gu, "*");

  // Only ASCII letters are left, which SQLite's `lower` folds the same.
  return foldCase ? glob.toLowerCase() : glob;
};

/** Not `app` in `app.worktrees`. */
const ENDS = "[^A-Za-z0-9_.-]*";

/** How a doubled slash or a `.` step reads after the folder it is in. */
const RESPELLED = ["//*", "/./*"];

/** A path up to each of its folders: `/code/app` gives `/code`. */
const above = (path: string) =>
  [...path.matchAll(/\//g)].flatMap(({ index }) => (index === 0 ? [] : [path.slice(0, index)]));

/** GLOBs for `path` as it is, or respelled: it reads as it is up to the first step that isn't. */
const spelledLike = (path: string, foldCase: boolean): ReadonlyArray<string> => {
  // Windows takes either slash at each step.
  if (path.includes("\\"))
    return [
      `*${path
        .split(/[\\/]/)
        .map((name) => literal(name, foldCase))
        .join("[/\\]*")}${ENDS}`,
    ];

  return [
    `*${literal(path, foldCase)}${ENDS}`,
    ...above(path).flatMap((folder) =>
      RESPELLED.map((step) => `*${literal(folder, foldCase)}${step}`)
    ),
  ];
};

export interface Naming {
  /** GLOBs, by a path's last name: one that matches none names no path. */
  readonly ends: ReadonlyArray<string>;
  /** GLOBs that say an item may name a path whose last name it has. */
  readonly whole: ReadonlyArray<string>;
}

/**
 * GLOBs finding an item's JSON that may name one of `paths`, or something in it, in any spelling
 * its volume takes. One that reads the items found must still tell a namesake elsewhere apart.
 */
export const namingGlobs = (paths: ReadonlyArray<string>, foldCase: boolean): Naming => {
  const last = [...new Set(paths.map((path) => path.split(/[\\/]/).at(-1)!))];
  // Windows takes either slash.
  const before = paths.some((path) => path.includes("\\")) ? "[/\\]" : "/";

  return {
    ends: last.map((name) => `*${before}${literal(name, foldCase)}${ENDS}`),
    whole: [...new Set(paths.flatMap((path) => spelledLike(path, foldCase)))],
  };
};

/**
 * The part of an item's JSON that says where it wrote: a command up to its output, which holds most
 * of the store's text and names paths it only read; a file tool's change; nothing of any other.
 */
export const WRITTEN_WHERE = `CASE
  WHEN data GLOB '{"_tag":"CommandExecution"*' THEN substr(data, 1, instr(data, '"output":"'))
  WHEN data GLOB '{"_tag":"FileChange"*' THEN data
  ELSE '' END`;

/** The sequence of each Turn's latest item, a Subagent's too; a Turn with none isn't in it. */
export const lastItems = (
  sql: SqlClient,
  { turnIds, upTo }: TurnsUpTo
): Effect.Effect<ReadonlyMap<TurnId, number>, ServiceError> =>
  Effect.gen(function* () {
    if (turnIds.length === 0) return new Map<TurnId, number>();

    const rows = yield* sql<{ turn_id: string; last: number }>`
      SELECT turn_id, MAX(sequence) AS last FROM turn_items
      WHERE turn_id IN ${sql.in(turnIds)} AND sequence <= ${upTo} GROUP BY turn_id`;

    return new Map(rows.map((row) => [TurnId.make(row.turn_id), row.last]));
  }).pipe(storeRead("read each Turn's latest item", "EventStore.lastItems"));

/** The Turns with an item that may name one of `paths` (`EventStore.turnsNaming`). */
export const turnsNaming = (
  sql: SqlClient,
  options: TurnsUpTo & {
    readonly paths: ReadonlyArray<string>;
    /** The volume takes the paths in any case. */
    readonly foldCase: boolean;
  }
): Effect.Effect<ReadonlyArray<TurnId>, ServiceError> =>
  Effect.gen(function* () {
    if (options.turnIds.length === 0 || options.paths.length === 0) return [];
    const where = sql.literal(options.foldCase ? `lower(${WRITTEN_WHERE})` : WRITTEN_WHERE);
    const { ends, whole } = namingGlobs(options.paths, options.foldCase);
    const written = sql.literal("written");

    const any = (text: typeof where, globs: ReadonlyArray<string>) =>
      sql.or(globs.map((glob) => sql`${text} GLOB ${glob}`));

    // Most items fail the first, short test, so the rest is asked of few and their text read once.
    const rows = yield* sql<{ turn_id: string }>`
      WITH near AS MATERIALIZED (
        SELECT turn_id, ${where} AS written FROM turn_items
        WHERE turn_id IN ${sql.in(options.turnIds)} AND sequence <= ${options.upTo}
          AND ${any(where, ends)})
      SELECT DISTINCT turn_id FROM near WHERE ${any(written, whole)}`;

    return rows.map((row) => TurnId.make(row.turn_id));
  }).pipe(storeRead("search turn items", "EventStore.turnsNaming"));

export type TurnsNaming = (
  options: Parameters<typeof turnsNaming>[1]
) => ReturnType<typeof turnsNaming>;

export type LastItems = (options: TurnsUpTo) => ReturnType<typeof lastItems>;

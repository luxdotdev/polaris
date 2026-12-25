/**
 * Which MySQL tables have a column their catalog keeps back. `information_schema.COLUMNS` leaves out,
 * without a word, each column the user has no privilege on (ADR 0091, V-527).
 */
import { Option, Schema } from "effect";
import type { LexicalMode } from "./guard.ts";
import { symbol } from "./readShape.ts";
import { readTokens } from "./readTokens.ts";
import type { CatalogReader } from "./readRelations.ts";
import type { ReadRelation } from "./readVisibility.ts";
import { keyOf } from "./tableRefs.ts";
import { identifier } from "./writeSql.ts";

const Created = Schema.decodeUnknownOption(
  Schema.Tuple([Schema.Struct({ "Create Table": Schema.String })])
);

/** The columns of a CREATE TABLE, whose names MySQL quotes; its keys start with a plain word. */
const createdColumns = (sql: string, mode: LexicalMode) => {
  let depth = 0;

  return (readTokens(sql, mode) ?? []).flatMap((token, i, tokens) => {
    if (symbol(token, "(")) depth++;
    else if (symbol(token, ")")) depth--;
    const before = tokens[i - 1];
    const starts = depth === 1 && (symbol(before, "(") || symbol(before, ","));

    return starts && token.kind === "name" ? [token.lower] : [];
  });
};

/** The keys of those of these tables with a column that isn't listed, or that can't be checked. */
export type PartialTables = (tables: ReadonlyArray<ReadRelation>) => Promise<ReadonlySet<string>>;

/**
 * SHOW CREATE TABLE names every column, invisible ones too, to a user with any privilege on the whole
 * table, and is refused to one with privileges on columns only. Each table is asked about once.
 */
export const partialTables = (tx: CatalogReader, mode: LexicalMode): PartialTables => {
  const known = new Map<string, boolean>();

  const isPartial = async ({ schema = "", name, columns }: ReadRelation) => {
    // MySQL shows its own catalog's columns to everyone.
    if (schema.toLowerCase() === "information_schema") return false;
    const table = `${identifier(schema, "mysql")}.${identifier(name, "mysql")}`;

    const rows = await Promise.resolve(tx.unsafe(`SHOW CREATE TABLE ${table}`, [])).catch(
      function refused() {
        return [];
      }
    );

    const created = Option.match(Created([...rows]), {
      onNone: () => [],
      onSome: ([row]) => createdColumns(row["Create Table"], mode),
    });

    const listed = new Set(columns.map((column) => column.name.toLowerCase()));

    return created.length !== listed.size || created.some((column) => !listed.has(column));
  };

  return async (tables) => {
    const partial = new Set<string>();

    for (const table of tables) {
      const exact = `${table.schema}\0${table.name}`;

      if (!known.has(exact)) known.set(exact, await isPartial(table));

      if (known.get(exact) === true) partial.add(keyOf(table));
    }

    return partial;
  };
};

/**
 * MySQL views and functions an agent's read can't trace: the database user lacks SHOW VIEW, or can't
 * see something they read. What they return may be a credential under any name (ADR 0091, V-521, V-527).
 */
import { catalogReadRefused } from "./catalogRead.ts";
import { isIdentifier, symbol } from "./readShape.ts";
import { readTokens, type ReadMode, type ReadToken } from "./readTokens.ts";
import type { ReadRelation } from "./readVisibility.ts";
import { keyOf, tableRefs, type TableRef } from "./tableRefs.ts";

type Tokens = ReadonlyArray<ReadToken>;

/** What the database user would need to see, to trace a view or function. */
export interface Closed {
  readonly name: string;
  readonly grant: "SELECT" | "SHOW VIEW" | "SELECT, SHOW VIEW" | "SHOW_ROUTINE";
}

/** For a routine this user may run and not read, or that isn't listed. */
export const NEEDS_ROUTINES: Closed = { name: "*.*", grant: "SHOW_ROUTINE" };

const nameOf = (relation: { readonly schema?: string; readonly name: string }) =>
  relation.schema === undefined ? relation.name : `${relation.schema}.${relation.name}`;

type Named = Parameters<typeof nameOf>[0];

const needsBoth = (named: Named): Closed => ({ name: nameOf(named), grant: "SELECT, SHOW VIEW" });

const needsSelect = (named: Named): Closed => ({ name: nameOf(named), grant: "SELECT" });

type Listed = ReadonlyMap<string, ReadRelation>;

const listedBy = (relations: ReadonlyArray<ReadRelation>): Listed =>
  new Map(relations.map((relation) => [keyOf(relation), relation]));

const isTable = (relation: ReadRelation) =>
  relation.definition === undefined && relation.closed !== true;

/** Whether the catalog lists the column, or a view's own text shows it has none by this name. */
const accounted = (relation: ReadRelation, column: string, mode: ReadMode) =>
  relation.columns.some((item) => item.name.toLowerCase() === column) ||
  (relation.definition !== undefined &&
    readTokens(relation.definition, mode)?.some(
      (token) => isIdentifier(token) && token.lower === column
    ) === false);

/**
 * The listed tables and views that a view's own text may take an unlisted column from. MySQL writes
 * that text itself, with every column as `table`.`column`; two tables may share an alias, so each counts.
 */
const doubted = (
  tokens: Tokens,
  refs: ReadonlyArray<TableRef>,
  listed: Listed,
  mode: ReadMode
): ReadonlyArray<ReadRelation> =>
  tokens.flatMap((token, i) => {
    if (token.kind !== "name" || token.clause === "from" || !symbol(tokens[i - 1], ".")) return [];

    if (symbol(tokens[i + 1], ".") || symbol(tokens[i + 1], "(")) return [];

    return refs.flatMap((ref) => {
      const relation = ref.as === tokens[i - 2]?.lower ? listed.get(keyOf(ref)) : undefined;

      return relation === undefined || accounted(relation, token.lower, mode) ? [] : [relation];
    });
  });

/** The tables whose column lists decide whether a view can be traced; mostly none. */
export const doubtedTables = (relations: ReadonlyArray<ReadRelation>, mode: ReadMode) => {
  const listed = listedBy(relations);

  return relations.flatMap(({ definition, schema }) => {
    const tokens = definition === undefined ? undefined : readTokens(definition, mode);

    if (tokens === undefined) return [];
    const refs = tableRefs(tokens, schema?.toLowerCase() ?? "");

    return doubted(tokens, refs, listed, mode).filter(isTable);
  });
};

/** What a view's own text reads that the catalog doesn't list, or lists without a column it takes. */
const unseen = (
  tokens: Tokens,
  refs: ReadonlyArray<TableRef>,
  listed: Listed,
  partial: ReadonlySet<string>,
  mode: ReadMode
): ReadonlyArray<Closed> => [
  ...refs.flatMap((ref) => (listed.has(keyOf(ref)) ? [] : [needsBoth(ref)])),
  ...doubted(tokens, refs, listed, mode).flatMap((relation): ReadonlyArray<Closed> => {
    if (!isTable(relation)) return [needsBoth(relation)];

    return partial.has(keyOf(relation)) ? [needsSelect(relation)] : [];
  }),
];

interface Marked {
  readonly relations: ReadonlyArray<ReadRelation>;
  readonly closed: ReadonlyArray<Closed>;
}

/**
 * The relations with every view that can't be traced marked, and why each can't. `partial` holds the
 * keys of the `doubtedTables` with a column the catalog keeps back.
 */
export const markClosed = (
  relations: ReadonlyArray<ReadRelation>,
  partial: ReadonlySet<string>,
  mode: ReadMode
): Marked => {
  const listed = listedBy(relations);
  const why = new Map<string, ReadonlyArray<Closed>>();

  const views = relations.flatMap((relation) => {
    if (relation.closed === true) {
      why.set(keyOf(relation), [{ name: nameOf(relation), grant: "SHOW VIEW" }]);

      return [];
    }

    if (relation.definition === undefined) return [];
    const tokens = readTokens(relation.definition, mode);

    // Text that can't be split hides every column already.
    if (tokens === undefined) return [];
    const refs = tableRefs(tokens, relation.schema?.toLowerCase() ?? "");
    const reasons = unseen(tokens, refs, listed, partial, mode);

    if (reasons.length > 0) why.set(keyOf(relation), reasons);

    return [{ key: keyOf(relation), refs }];
  });

  // A view over a closed one is closed too, however deep.
  for (let size = -1; size !== why.size;) {
    size = why.size;

    for (const { key, refs } of views) {
      const reasons = refs.flatMap((ref) => why.get(keyOf(ref)) ?? []);

      if (!why.has(key) && reasons.length > 0) why.set(key, reasons);
    }
  }

  return {
    relations: relations.map((relation) =>
      why.has(keyOf(relation)) ? { ...relation, closed: true } : relation
    ),
    closed: distinct([...why.values()].flat()),
  };
};

/** A stored function's own text. */
export interface Body {
  readonly schema: string;
  readonly text: string;
  /** With the SQL mode it was created in, which decides whether `"vault"` is a name. */
  readonly mode: ReadMode;
}

/** The tables a function's body, or a view's own text, reads. */
export const bodyRefs = ({ schema, text, mode }: Body) =>
  tableRefs(readTokens(text, mode) ?? [], schema);

/** The listed tables a function's body reads. */
export const bodyTables = (body: Body, relations: ReadonlyArray<ReadRelation>) => {
  const read = new Set(bodyRefs(body).map(keyOf));

  return relations.filter((relation) => isTable(relation) && read.has(keyOf(relation)));
};

/**
 * The tables a function's body reads that the catalog doesn't list, or lists only in part. A person
 * wrote the body, so which columns it takes isn't decided: it may take any (ADR 0091, V-527).
 */
export const unseenIn = (
  body: Body,
  relations: ReadonlyArray<ReadRelation>,
  partial: ReadonlySet<string>
): ReadonlyArray<Closed> => {
  const listed = listedBy(relations);

  return bodyRefs(body).flatMap((ref) => {
    if (!listed.has(keyOf(ref))) return [needsBoth(ref)];

    return partial.has(keyOf(ref)) ? [needsSelect(ref)] : [];
  });
};

/** The views whose text this user can't read, before `markClosed` adds those over them. */
export const unreadViews = (relations: ReadonlyArray<ReadRelation>): ReadonlyArray<Closed> =>
  relations.flatMap((relation) =>
    relation.closed === true ? [{ name: nameOf(relation), grant: "SHOW VIEW" }] : []
  );

const distinct = (closed: ReadonlyArray<Closed>) => [
  ...new Map(closed.map((item) => [`${item.name}\0${item.grant}`, item])).values(),
];

const SHOWN = 3;

const askFor = (closed: ReadonlyArray<Closed>) => {
  const all = distinct(closed);
  const names = all.slice(0, SHOWN).map((item) => `${item.grant} on ${item.name}`);
  const more = all.length > SHOWN ? ` and the same on ${all.length - SHOWN} more` : "";

  return `Ask a database admin to grant this user ${names.join(", ")}${more}`;
};

/** Why an agent's read hid values, and what the user can do about it. */
export const closedNote = (closed: ReadonlyArray<Closed>): string =>
  "Some values are [redacted] because this database user can't see everything a view or function reads, so Polaris can't tell which values are a credential. " +
  `${askFor(closed)}, so Polaris can check it and show what is safe.`;

/** Why an agent's read was refused: something behind it may read a catalog. */
export const uncheckedRefused = (closed: ReadonlyArray<Closed>) =>
  catalogReadRefused(
    "Polaris can't check whether this statement reads a database catalog: this database user can't see everything a view or function in it reads.",
    `${askFor(closed)}, or read the tables directly.`
  );

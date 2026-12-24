/**
 * MySQL views an agent's read can't trace: the database user lacks SHOW VIEW, or can't see something
 * the view reads. Their columns may hold a credential under any name (ADR 0091, V-521).
 */
import { isIdentifier } from "./readShape.ts";
import { readTokens, type ReadMode, type ReadToken } from "./readTokens.ts";
import type { ReadRelation } from "./readVisibility.ts";

type Tokens = ReadonlyArray<ReadToken>;

/** What the database user would need to see, to trace a view. */
export interface Closed {
  readonly name: string;
  readonly grant: "SHOW VIEW" | "SELECT, SHOW VIEW";
}

interface TableRef {
  readonly schema: string;
  readonly name: string;
  /** The name its columns are written with. */
  readonly as: string;
}

const symbol = (token: ReadToken | undefined, text: string) =>
  token?.kind === "symbol" && token.lower === text;

const word = (token: ReadToken | undefined, ...words: ReadonlyArray<string>) =>
  token?.kind === "word" && words.includes(token.lower);

/** Words that may stand where a table does without naming one the catalog lists. */
const NOT_TABLES = ["select", "with", "values", "table", "lateral", "dual"];

/** Whether a table may be written at `i`: after FROM, JOIN or TABLE, a comma or an open bracket. */
const tablePlace = (tokens: Tokens, i: number) => {
  const before = tokens[i - 1];

  if (word(before, "table")) return true;

  if (tokens[i]!.clause !== "from") return false;

  if (symbol(before, "(")) return !word(tokens[i - 2], "index", "key", "partition");

  return symbol(before, ",") || word(before, "from", "join", "straight_join");
};

/** `c AS (` or `c(a, b) AS (`: the names a WITH gives. */
const cteNames = (tokens: Tokens) =>
  new Set(
    tokens.flatMap((token, i) => {
      if (!isIdentifier(token)) return [];
      let next = i + 1;

      if (symbol(tokens[next], "(")) while (next < tokens.length && !symbol(tokens[next++], ")"));

      return word(tokens[next], "as") && symbol(tokens[next + 1], "(") ? [token.lower] : [];
    })
  );

/** The tables some SQL reads; one written without a schema is in `schema`, or is a CTE. */
const tableRefs = (tokens: Tokens, schema: string): ReadonlyArray<TableRef> => {
  const ctes = cteNames(tokens);

  return tokens.flatMap((token, i) => {
    if (!isIdentifier(token) || !tablePlace(tokens, i)) return [];
    const qualified = symbol(tokens[i + 1], ".");
    const name = qualified ? tokens[i + 2]!.lower : token.lower;
    const after = tokens[i + (qualified ? 3 : 1)];

    if (!qualified && (ctes.has(name) || symbol(after, "(") || word(token, ...NOT_TABLES)))
      return [];

    return [
      {
        schema: qualified ? token.lower : schema,
        name,
        as: after?.kind === "name" ? after.lower : name,
      },
    ];
  });
};

const keyOf = (relation: { readonly schema?: string; readonly name: string }) =>
  `${relation.schema ?? ""}\0${relation.name}`.toLowerCase();

const nameOf = (relation: { readonly schema?: string; readonly name: string }) =>
  relation.schema === undefined ? relation.name : `${relation.schema}.${relation.name}`;

const needsBoth = (ref: TableRef): Closed => ({ name: nameOf(ref), grant: "SELECT, SHOW VIEW" });

/**
 * The tables a view's own text reads that the catalog doesn't list, or lists without a column the
 * text takes. MySQL writes that text itself, with every column as `table`.`column`.
 */
const unseen = (
  tokens: Tokens,
  refs: ReadonlyArray<TableRef>,
  listed: ReadonlyMap<string, ReadRelation>
): ReadonlyArray<Closed> => {
  const missing = refs.filter((ref) => !listed.has(keyOf(ref)));

  const partial = tokens.flatMap((token, i) => {
    if (token.kind !== "name" || token.clause === "from" || !symbol(tokens[i - 1], ".")) return [];

    if (symbol(tokens[i + 1], ".") || symbol(tokens[i + 1], "(")) return [];
    const from = refs.filter((ref) => ref.as === tokens[i - 2]?.lower && listed.has(keyOf(ref)));

    const shown = from.some((ref) =>
      listed.get(keyOf(ref))!.columns.some((column) => column.name.toLowerCase() === token.lower)
    );

    return shown ? [] : from;
  });

  return [...missing, ...partial].map(needsBoth);
};

interface Marked {
  readonly relations: ReadonlyArray<ReadRelation>;
  readonly closed: ReadonlyArray<Closed>;
}

/** The relations with every view that can't be traced marked, and why each can't. */
export const markClosed = (relations: ReadonlyArray<ReadRelation>, mode: ReadMode): Marked => {
  const listed = new Map(relations.map((relation) => [keyOf(relation), relation]));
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
    const reasons = unseen(tokens, refs, listed);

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

/** The tables a stored function's body reads that the catalog doesn't list. */
export const unlistedIn = (
  body: string,
  schema: string,
  relations: ReadonlyArray<ReadRelation>,
  mode: ReadMode
): ReadonlyArray<Closed> => {
  const listed = new Set(relations.map(keyOf));

  return tableRefs(readTokens(body, mode) ?? [], schema)
    .filter((ref) => !listed.has(keyOf(ref)))
    .map(needsBoth);
};

const distinct = (closed: ReadonlyArray<Closed>) => [
  ...new Map(closed.map((item) => [`${item.name}\0${item.grant}`, item])).values(),
];

const SHOWN = 3;

/** Why an agent's read hid values, and what the user can do about it. */
export const closedNote = (closed: ReadonlyArray<Closed>): string => {
  const all = distinct(closed);
  const names = all.slice(0, SHOWN).map((item) => `${item.grant} on ${item.name}`);
  const more = all.length > SHOWN ? ` and the same on ${all.length - SHOWN} more` : "";

  return (
    "Some values are [redacted] because this database user can't read how a view is defined, so Polaris can't tell which of its columns hold a credential. " +
    `Ask a database admin to grant this user ${names.join(", ")}${more}, so Polaris can check the view and show what is safe.`
  );
};

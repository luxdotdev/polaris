/** The tables some MySQL text reads, whether MySQL wrote it (a view) or a person did (a function). */
import { closing, isIdentifier, symbol, word } from "./readShape.ts";
import type { ReadToken } from "./readTokens.ts";

type Tokens = ReadonlyArray<ReadToken>;

export interface TableRef {
  readonly schema: string;
  readonly name: string;
  /** The name its columns are written with. */
  readonly as: string;
}

export const keyOf = (relation: { readonly schema?: string; readonly name: string }) =>
  `${relation.schema ?? ""}\0${relation.name}`.toLowerCase();

/** Words that may stand where a table does without naming one the catalog lists. */
const NOT_TABLES = ["select", "with", "values", "table", "lateral", "dual"];

/** What a statement of a routine's body may start after. */
const OPENERS = ["begin", "do", "else", "loop", "repeat", "then"];

/** Whether `i` is the cursor in `FETCH FROM c` or `FETCH NEXT FROM c`, not in `SELECT t.fetch FROM c`. */
const isCursor = (tokens: Tokens, i: number) => {
  const fetch = word(tokens[i - 2], "next") ? i - 3 : i - 2;
  const before = tokens[fetch - 1];

  return (
    word(tokens[i - 1], "from") &&
    word(tokens[fetch], "fetch") &&
    (symbol(before, ";") || (word(before, ...OPENERS) && !symbol(tokens[fetch - 2], ".")))
  );
};

/** Whether a table may be written at `i`: after FROM, JOIN or TABLE, a comma or an open bracket. */
const tablePlace = (tokens: Tokens, i: number) => {
  const before = tokens[i - 1];

  if (word(before, "table")) return true;

  if (tokens[i]!.clause !== "from") return false;

  if (isCursor(tokens, i)) return false;

  // `{oj a LEFT JOIN b}`
  if (word(before, "oj")) return symbol(tokens[i - 2], "{");

  if (symbol(before, "(")) return !word(tokens[i - 2], "index", "key", "partition");

  return symbol(before, ",") || word(before, "from", "join", "straight_join");
};

/** Where a CTE's name stands for it; anywhere else the same name is a table's. */
interface CteScope {
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

/** The end of the brackets or the statement around `i`. */
const enclosingEnd = (tokens: Tokens, i: number) => {
  let depth = 0;

  for (let at = i; at < tokens.length; at++) {
    if (symbol(tokens[at], "(")) depth++;
    else if (symbol(tokens[at], ")") && --depth < 0) return at;
    else if (symbol(tokens[at], ";")) return at;
  }

  return tokens.length;
};

/** `WITH c AS (…), d(a, b) AS (…)`: each name counts after its own query, or in it if RECURSIVE. */
const cteScopes = (tokens: Tokens) =>
  tokens.flatMap((token, i) => {
    if (!word(token, "with")) return [];
    const recursive = word(tokens[i + 1], "recursive");
    const to = enclosingEnd(tokens, i);
    const scopes: CteScope[] = [];

    for (let at = i + (recursive ? 2 : 1); isIdentifier(tokens[at]);) {
      const as = symbol(tokens[at + 1], "(") ? closing(tokens, at + 1) + 1 : at + 1;

      if (!word(tokens[as], "as") || !symbol(tokens[as + 1], "(")) break;
      const close = closing(tokens, as + 1);
      scopes.push({ name: tokens[at]!.lower, from: recursive ? as : close, to });

      if (!symbol(tokens[close + 1], ",")) break;
      at = close + 2;
    }

    return scopes;
  });

/** The tables some SQL reads; one written without a schema is in `schema`, or is a CTE. */
export const tableRefs = (tokens: Tokens, schema: string): ReadonlyArray<TableRef> => {
  const ctes = cteScopes(tokens);

  const isCte = (name: string, i: number) =>
    ctes.some((cte) => cte.name === name && cte.from < i && i < cte.to);

  return tokens.flatMap((token, i) => {
    if (!isIdentifier(token) || !tablePlace(tokens, i)) return [];
    const qualified = symbol(tokens[i + 1], ".");
    const name = qualified ? tokens[i + 2]!.lower : token.lower;
    const after = tokens[i + (qualified ? 3 : 1)];

    if (!qualified && (isCte(name, i) || symbol(after, "(") || word(token, ...NOT_TABLES)))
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

/** What a read statement's tokens do with its tables: whole rows, renamed columns, set operations. */
import type { ReadMode, ReadToken } from "./readTokens.ts";

type Tokens = ReadonlyArray<ReadToken>;

/**
 * Words PostgreSQL never takes as a table's name or alias. Any other word may be one, `first` and
 * `rows` too; SQLite takes even these as a CTE's name, which `renamesColumns` allows for.
 */
const RESERVED = new Set(
  (
    "all analyse analyze and any array as asc asymmetric authorization binary both case cast check " +
    "collate collation column concurrently constraint create cross default deferrable desc " +
    "distinct do else end except false fetch for foreign freeze from full grant group having " +
    "ilike in initially inner intersect into is isnull join lateral leading left like limit " +
    "natural not notnull null offset on only or order outer overlaps placing primary references " +
    "returning right select similar some symmetric table tablesample then to " +
    "trailing true union unique using variadic when where window with"
  ).split(" ")
);

/** After one of these a name is read; after anything else (`expr name`, `AS name`) it is given. */
const READS_NEXT = new Set([
  ..."select distinct all where and or not on having when then else case in using".split(" "),
  ...", . ( = < > + - * / % | & ~ ! [".split(" "),
]);

/** What follows `AS` when it defines a query, not a name. */
const QUERY_OPENS = new Set(["(", "materialized", "not"]);

export const symbol = (token: ReadToken | undefined, text: string) =>
  token?.kind === "symbol" && token.lower === text;

export const word = (token: ReadToken | undefined, ...words: ReadonlyArray<string>) =>
  token?.kind === "word" && words.includes(token.lower);

export const isIdentifier = (token: ReadToken | undefined) =>
  token?.kind === "name" || token?.kind === "word";

const isName = (token: ReadToken | undefined) =>
  token?.kind === "name" || (token?.kind === "word" && !RESERVED.has(token.lower));

const sorts = (tokens: Tokens, i: number) =>
  word(tokens[i - 1], "by") && word(tokens[i - 2], "order", "group", "partition");

/** The statement gives this name to something: an alias, a table, a call. */
export const gives = (tokens: Tokens, i: number) => {
  const before = tokens[i - 1];

  return (
    tokens[i]!.clause === "from" ||
    symbol(tokens[i + 1], "(") ||
    before === undefined ||
    before.kind === "literal" ||
    before.kind === "name" ||
    (!READS_NEXT.has(before.lower) && !sorts(tokens, i))
  );
};

/** An item of a select list on its own: `SELECT a, t.b FROM`. */
export const plainItem = (tokens: Tokens, i: number) => {
  const [before, after] = [tokens[i - 1], tokens[i + 1]];

  return (
    tokens[i]!.clause === "select" &&
    (symbol(before, ",") || symbol(before, ".") || word(before, "select", "distinct", "all")) &&
    (after === undefined ||
      word(after, "from") ||
      [",", ")", ";"].some((text) => symbol(after, text)))
  );
};

/** Names in a FROM clause: tables and their aliases. */
export const fromNames = (tokens: Tokens) =>
  new Set(
    tokens.filter((token) => token.clause === "from" && isName(token)).map((token) => token.lower)
  );

/** `u.*` as a whole select item, which lists columns; anywhere else (`u.*::text`) it is a row. */
const listsColumns = (tokens: Tokens, star: number) => {
  let first = star;

  while (symbol(tokens[first - 1], ".")) first -= 2;
  const [before, after] = [tokens[first - 1], tokens[star + 1]];

  return (
    tokens[star]!.clause === "select" &&
    (symbol(before, ",") || word(before, "select", "distinct", "all")) &&
    (after === undefined ||
      word(after, "from", "union", "intersect", "except") ||
      [",", ")", ";"].some((text) => symbol(after, text)))
  );
};

/** A table, alias or CTE used as a value: `SELECT u`, `to_jsonb(u.*)`, or `u.row_to_json`. */
export const wholeRow = (
  tokens: Tokens,
  tables: ReadonlySet<string>,
  rowFunctions: ReadonlyArray<string>
) =>
  tokens.some((token, i) => {
    if (symbol(tokens[i - 1], "."))
      return (
        (symbol(token, "*") && !listsColumns(tokens, i)) ||
        (isIdentifier(token) && rowFunctions.includes(token.lower))
      );

    return (
      token.clause !== "from" &&
      isIdentifier(token) &&
      tables.has(token.lower) &&
      !symbol(tokens[i + 1], ".") &&
      !symbol(tokens[i + 1], "(")
    );
  });

/** Where the bracket opened at `open` closes. */
export const closing = (tokens: Tokens, open: number) => {
  let depth = 0;

  for (let i = open; i < tokens.length; i++) {
    if (symbol(tokens[i], "(")) depth++;
    else if (symbol(tokens[i], ")") && --depth === 0) return i;
  }

  return tokens.length;
};

/**
 * A column alias list: `t(a, b)` after a FROM alias, `c(a, b) AS (…)` in a WITH or a view. `syntax`
 * is the engine's `fromSyntax`.
 */
export const renamesColumns = (tokens: Tokens, syntax: ReadonlySet<string>) =>
  tokens.some((token, i) => {
    const named = tokens[i - 1];

    if (!symbol(token, "(") || !isIdentifier(named)) return false;
    const before = tokens[i - 2];

    if (named!.clause === "from" && !word(named, ...syntax))
      return (
        word(before, "as") ||
        (isIdentifier(before) && !word(before, ...syntax)) ||
        symbol(before, ")")
      );
    const close = closing(tokens, i);

    return (
      word(tokens[close + 1], "as") &&
      (QUERY_OPENS.has(tokens[close + 2]?.lower ?? "") || word(tokens[close + 2], "select", "with"))
    );
  });

export const combines = (tokens: Tokens) =>
  tokens.some((token) => word(token, "union", "intersect", "except"));

/** Columns taken without naming them: `*`, `t.*` or `TABLE t`; `count(*)` and `a * b` aren't. */
export const takesAll = (tokens: Tokens) =>
  tokens.some((token, i) => {
    if (word(token, "table")) return true;

    if (!symbol(token, "*")) return false;
    const [before, after] = [tokens[i - 1], tokens[i + 1]];

    if (symbol(before, "(") && symbol(after, ")")) return false;

    const operand =
      isName(before) ||
      before?.kind === "literal" ||
      symbol(before, ")") ||
      /^[\d.]*\d$/.test(before?.lower ?? "");

    const follows =
      isName(after) ||
      after?.kind === "literal" ||
      symbol(after, "(") ||
      /^\d/.test(after?.lower ?? "");

    return !(operand && follows);
  });

/** The containment rule compares spellings, never resolves table or column bindings (ADR 0091). */
export const looseName = (name: string) =>
  name.normalize("NFKC").toUpperCase().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

export const nonAscii = (name: string) => /[^\p{ASCII}]/u.test(name);

type ContainmentInput = {
  readonly tokens: Tokens;
  readonly spellings: ReadonlyArray<string>;
};

const MYSQL_ESCAPES = new Map([
  ["0", "\0"],
  ["b", "\b"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["Z", "\x1a"],
  ["'", "'"],
  ['"', '"'],
  ["\\", "\\"],
  ["%", "\\%"],
  ["_", "\\_"],
]);

function mysqlString(raw: string, escapes: boolean): string | undefined {
  let unknown = false;
  const inner = raw.slice(1, -1);
  const quote = raw[0]!;

  const decoded = inner.replace(escapes ? /\\[\s\S]|''|""/g : /''|""/g, (part) => {
    if (!part.startsWith("\\")) return part[0] === quote ? quote : part;
    const value = MYSQL_ESCAPES.get(part[1]!);
    unknown ||= value === undefined;

    return value ?? "";
  });

  return unknown ? undefined : decoded;
}

function containmentSpelling(token: ReadToken, sql: string, mode: ReadMode, escapes: boolean) {
  if (symbol(token, ";")) return undefined;
  const raw = sql.slice(token.start, token.end);

  if (mode.engine !== "mysql") return token.text ?? token.lower;

  if (mode.sqlMode == null && /[\\"]/.test(raw)) return undefined;

  return token.kind === "literal" ? mysqlString(raw, escapes) : (token.text ?? token.lower);
}

/** Shared lexer output, with an independent check of forms that containment can't read. */
export function containmentInput(tokens: Tokens, sql: string, mode: ReadMode, view: boolean) {
  if (mode.engine === "mysql" && /\/\*(?:[!+]|[mM]!)/.test(sql)) return undefined;
  const sqliteView = view && mode.engine === "sqlite";
  const start = sqliteView ? tokens.findIndex((t) => word(t, "as")) : -1;

  if (sqliteView && (start < 0 || !word(tokens[0], "create"))) return undefined;
  const tail = symbol(tokens.at(-1), ";") ? -1 : tokens.length;
  const body = tokens.slice(start + 1, tail);

  const escapes =
    mode.engine === "mysql" && !mode.sqlMode?.split(",").includes("NO_BACKSLASH_ESCAPES");

  const spellings: string[] = [];

  for (const token of body) {
    const spelling = containmentSpelling(token, sql, mode, escapes);

    if (spelling === undefined) return undefined;
    spellings.push(spelling);
  }

  return { tokens: body, spellings };
}

const STATEMENTS = ["select", "with", "values", "table"];

const SET = ["union", "intersect", "except"];

const LIST_END = ["from", "where", "having", "limit", "into", ...SET];

const MYSQL_MODIFIERS = [
  "distinctrow",
  "high_priority",
  "straight_join",
  "sql_small_result",
  "sql_big_result",
  "sql_buffer_result",
  "sql_no_cache",
  "sql_calc_found_rows",
];

const keywordAt = (tokens: Tokens, i: number, words: ReadonlyArray<string>) =>
  word(tokens[i], ...words) && !symbol(tokens[i - 1], ".") && !word(tokens[i - 1], "as");

const endOfList = (tokens: Tokens, i: number) =>
  keywordAt(tokens, i, LIST_END) ||
  (keywordAt(tokens, i, ["group", "order"]) && word(tokens[i + 1], "by")) ||
  (keywordAt(tokens, i, ["window"]) && word(tokens[i + 2], "as"));

interface List {
  readonly at: number;
  readonly open: number;
  readonly items: ReadonlyArray<readonly [number, number]>;
}

function selectItems(
  tokens: Tokens,
  at: number,
  open: number,
  ends: ReadonlyMap<number, number>,
  mode: ReadMode
): List {
  const items: Array<readonly [number, number]> = [];
  const modifiers = mode.engine === "mysql" ? MYSQL_MODIFIERS : [];
  let start = at + 1;

  while (word(tokens[start], "all", "distinct", ...modifiers)) start++;
  let i = start;

  for (const close = ends.get(open) ?? tokens.length; i < close && !endOfList(tokens, i); i++) {
    if (symbol(tokens[i], ",")) {
      items.push([start, i]);
      start = i + 1;
    }

    i = ends.get(i) ?? i;
  }

  return { at, open, items: [...items, [start, i]] };
}

function selectLists(tokens: Tokens, mode: ReadMode) {
  const ends = new Map<number, number>();
  const selects: Array<{ at: number; open: number }> = [];
  const stack: number[] = [];
  let complex = false;
  const tables: number[] = [];
  const variables = mode.engine === "mysql" && tokens.some((token) => symbol(token, "@"));

  for (const [i, token] of tokens.entries()) {
    if (symbol(token, "(")) stack.push(i);
    else if (symbol(token, ")")) {
      const open = stack.pop();

      if (open === undefined) return undefined;
      ends.set(open, i);
    } else if (keywordAt(tokens, i, ["select"])) selects.push({ at: i, open: stack.at(-1) ?? -1 });
    else if (keywordAt(tokens, i, [...SET, "with", "table", "values"])) {
      complex = true;

      if (word(token, "table")) tables.push(i + 1);
    }
  }

  if (stack.length > 0) return undefined;
  const lists = selects.map(({ at, open }) => selectItems(tokens, at, open, ends, mode));

  return { lists, ends, flat: !complex && !variables && lists.length === 1, tables, variables };
}

/** The outer projection of a single flat SELECT, for direct SQLite catalog reads. */
export function flatSelectList(tokens: Tokens, mode: ReadMode) {
  const statement = selectLists(tokens, mode);

  return statement?.flat === true && statement.lists[0]?.at === 0 ? statement.lists[0] : undefined;
}

const projectionStar = (item: Tokens) =>
  symbol(item.at(-1), "*") &&
  item.every((token, i) => {
    if (i === item.length - 1) return i % 2 === 0;

    return i % 2 === 0 ? isIdentifier(token) || token.kind === "literal" : symbol(token, ".");
  });

/** Only these strings are read as values, not names in a source, projection or alias. */
const valueString = (tokens: Tokens, i: number) =>
  tokens[i]?.kind === "literal" &&
  ["=", "<", ">"].some((op) => symbol(tokens[i - 1], op)) &&
  !symbol(tokens[i + 1], ".");

function outerList(tokens: Tokens, lists: ReadonlyArray<List>, ends: ReadonlyMap<number, number>) {
  let start = 0;
  let end = tokens.length;

  while (end > start && ends.get(start) === end - 1) {
    start++;
    end--;
  }

  return lists.find((list) => list.open === start - 1);
}

function starInExists(tokens: Tokens, list: List, end: number, ends: ReadonlyMap<number, number>) {
  if (
    !word(tokens[list.open - 1], "exists") ||
    list.at !== list.open + 1 ||
    list.items.length !== 1
  )
    return false;

  for (let i = list.items[0]![1]; i < end; i++) {
    if (keywordAt(tokens, i, [...SET, "having", "limit", "offset"])) return false;
    i = ends.get(i) ?? i;
  }

  return true;
}

function readsHiddenSource(
  input: ContainmentInput,
  from: number,
  end: number,
  ends: ReadonlyMap<number, number>,
  sources: ReadonlySet<string>
) {
  for (let i = from; i < end; i++) {
    if (keywordAt(input.tokens, i, SET)) break;

    if (!valueString(input.tokens, i) && sources.has(looseName(input.spellings[i]!))) return true;

    if (word(input.tokens[i + 1], ...STATEMENTS)) i = ends.get(i) ?? i;
  }

  return false;
}

function tableStar(input: ContainmentInput, at: number, sources: ReadonlySet<string>) {
  const name = input.spellings[at + (symbol(input.tokens[at + 1], ".") ? 2 : 0)];

  return name !== undefined && sources.has(looseName(name));
}

function interiorStar(
  input: ContainmentInput,
  list: List,
  ends: ReadonlyMap<number, number>,
  sources: ReadonlySet<string>
) {
  const { tokens } = input;
  const end = ends.get(list.open) ?? tokens.length;
  const star = list.items.some(([a, b]) => projectionStar(tokens.slice(a, b)));

  // Both engines expand even a qualified star only against the SELECT's own sources.
  return (
    star &&
    !starInExists(tokens, list, end, ends) &&
    readsHiddenSource(input, list.items.at(-1)![1], end, ends, sources)
  );
}

interface ItemCheck {
  readonly star: boolean;
  readonly mentions: boolean;
}

function itemMask(
  items: ReadonlyArray<ItemCheck>,
  names: ReadonlyArray<string>,
  sensitive: (name: string) => boolean
) {
  const extra = names.length - items.length;
  const firstStar = items.findIndex((item) => item.star);
  const lastStar = items.findLastIndex((item) => item.star);

  if (extra < 0 || (firstStar < 0 && extra !== 0)) return undefined;
  const columns = names.map(() => false);

  // With several stars, veto every position an item could occupy without resolving bindings.
  for (const [i, { star, mentions }] of items.entries()) {
    const first = i + (i > lastStar ? extra : 0);
    const last = i + (firstStar >= 0 && i >= firstStar ? extra : 0);

    for (let j = first; j <= last; j++) columns[j] ||= mentions || (star && sensitive(names[j]!));
  }

  return columns;
}

/** A second veto; undefined hides the whole result. It never makes an origin visible. */
export function readContainment(
  input: ContainmentInput,
  mode: ReadMode,
  names: ReadonlyArray<string>,
  sensitive: (name: string) => boolean,
  hiddenSources: ReadonlySet<string>
) {
  const { tokens, spellings } = input;
  const statement = selectLists(tokens, mode);

  if (statement === undefined || statement.variables) return undefined;
  const outer = outerList(tokens, statement.lists, statement.ends);

  const mentionsAt = (i: number) =>
    tokens[i]?.kind !== "symbol" && (nonAscii(spellings[i]!) || sensitive(spellings[i]!));

  if (!statement.flat) {
    if (tokens.some((_, i) => !valueString(tokens, i) && mentionsAt(i))) return undefined;

    if (
      hiddenSources.size > 0 &&
      (statement.tables.some((at) => tableStar(input, at, hiddenSources)) ||
        statement.lists.some(
          (list) => list !== outer && interiorStar(input, list, statement.ends, hiddenSources)
        ))
    )
      return undefined;
  }

  if (outer === undefined) return names.map(() => false);

  const items = outer.items.map(([a, b]) => ({
    star: projectionStar(tokens.slice(a, b)),
    mentions: statement.flat && tokens.slice(a, b).some((_, i) => mentionsAt(a + i)),
  }));

  return itemMask(items, names, (name) => sensitive(name) || nonAscii(name));
}

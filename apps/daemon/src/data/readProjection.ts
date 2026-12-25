/** The small SELECT grammar that supports column-origin proofs (ADR 0091). */
import { isIdentifier, symbol, word } from "./readShape.ts";
import type { ReadMode, ReadToken } from "./readTokens.ts";

export type Tokens = ReadonlyArray<ReadToken>;

type Mode = ReadMode["engine"];

export interface Query {
  readonly ctes: ReadonlyArray<Cte>;
  readonly recursive: boolean;
  readonly arms: ReadonlyArray<Select>;
}

interface Cte {
  readonly name: string;
  readonly span: SourceSpan;
  readonly columns: ReadonlyArray<string> | undefined;
  readonly query: Query;
}

export interface Select {
  readonly items: ReadonlyArray<Tokens>;
  readonly sources: ReadonlyArray<Source>;
  /** Predicates that a result-producing subquery also has to prove safe. */
  readonly predicates: ReadonlyArray<Tokens> | undefined;
}

export type JoinColumns = "natural" | ReadonlyArray<string>;

export interface SourceSpan {
  readonly start: number;
  readonly end: number;
}

export type Source = {
  readonly alias: string;
  readonly merge?: JoinColumns;
} & (
  | { readonly table: string; readonly schema: string | undefined; readonly span: SourceSpan }
  | { readonly query: Query }
  | { readonly metadata: string; readonly argument: string; readonly span: SourceSpan }
);

interface From {
  readonly at: number;
  readonly sources: ReadonlyArray<Source>;
  readonly predicates: ReadonlyArray<Tokens>;
  readonly grouped?: boolean;
}

const DEPTH = 16;

const SET_OPS = ["union", "intersect", "except"];

const TAIL = ["where", "group", "having", "window", "order", "limit", "for"];

const JOIN_PREFIX = ["inner", "left", "right", "outer", "full", "cross", "natural"];

const JOIN = ["join", "straight_join"];

const HINT = ["use", "force", "ignore"];

const NOT_ALIAS = [
  ...SET_OPS,
  ...TAIL,
  ...JOIN_PREFIX,
  ...JOIN,
  ...HINT,
  "on",
  "using",
  "indexed",
  "not",
  "partition",
  "as",
];

export const identifierText = (token: ReadToken | undefined) =>
  isIdentifier(token) && (token?.kind === "name" || !/^\d+$/.test(token!.lower))
    ? (token!.text ?? token!.lower)
    : undefined;

function brackets(tokens: Tokens) {
  const ends = new Map<number, number>();
  const opened: number[] = [];

  for (const [i, token] of tokens.entries()) {
    if (symbol(token, "(")) opened.push(i);

    if (symbol(token, ")")) {
      const open = opened.pop();

      if (open === undefined) return undefined;
      ends.set(open, i);
    }
  }

  return opened.length ? undefined : ends;
}

class Projection {
  constructor(
    private readonly tokens: Tokens,
    private readonly ends: ReadonlyMap<number, number>,
    private readonly mode: Mode
  ) {}

  private *level(lo: number, hi: number) {
    for (let i = lo; i < hi; i++) {
      yield i;
      i = this.ends.get(i) ?? i;
    }
  }

  private keyword(i: number, list: ReadonlyArray<string>) {
    return (
      !symbol(this.tokens[i - 1], ".") &&
      !word(this.tokens[i - 1], "as") &&
      word(this.tokens[i], ...list)
    );
  }

  private ranges(
    lo: number,
    hi: number,
    split: (i: number) => boolean,
    next = (i: number) => i + 1
  ) {
    const ranges: Array<readonly [number, number]> = [];

    for (const i of this.level(lo, hi))
      if (split(i)) {
        ranges.push([lo, i]);
        lo = next(i);
      }

    return [...ranges, [lo, hi] as const];
  }

  query(lo: number, hi: number, depth = 0): Query | undefined {
    if (depth >= DEPTH || hi <= lo) return undefined;

    if (this.ends.get(lo) === hi - 1) return this.query(lo + 1, hi - 1, depth + 1);
    const withClause = this.ctes(lo, hi, depth);

    if (withClause === undefined) return undefined;
    const arms: Select[] = [];

    const parts = this.ranges(
      withClause.at,
      hi,
      (i) => this.keyword(i, SET_OPS),
      (i) => i + (word(this.tokens[i + 1], "all", "distinct") ? 2 : 1)
    );

    for (const [start, end] of parts) {
      const arm = this.select(start, end, depth);

      if (arm === undefined) return undefined;
      arms.push(arm);
    }

    return { ctes: withClause.ctes, arms, recursive: withClause.recursive };
  }

  private ctes(lo: number, hi: number, depth: number) {
    const ctes: Cte[] = [];

    if (!word(this.tokens[lo], "with")) return { at: lo, ctes, recursive: false };
    const recursive = word(this.tokens[lo + 1], "recursive");
    let at = lo + (recursive ? 2 : 1);

    while (at < hi) {
      const entry = this.cte(at, hi, depth);

      if (entry === undefined) return undefined;
      ctes.push(entry.cte);
      at = entry.end;

      if (!symbol(this.tokens[at], ",")) return { at, ctes, recursive };
      at++;
    }

    return undefined;
  }

  private cte(lo: number, hi: number, depth: number) {
    const name = this.tableName(lo);
    const close = this.ends.get(lo + 1);
    const columns = close === undefined ? undefined : this.columnNames(lo + 2, close);
    const as = close === undefined ? lo + 1 : close + 1;

    if (name === undefined || (close !== undefined && columns === undefined)) return undefined;

    if (!word(this.tokens[as], "as")) return undefined;
    const end = this.ends.get(as + 1);

    if (end === undefined || end >= hi) return undefined;
    const query = this.query(as + 2, end, depth + 1);

    return query === undefined
      ? undefined
      : { cte: { name, span: this.span(lo, lo + 1), columns, query }, end: end + 1 };
  }

  private columnNames(lo: number, hi: number) {
    const names: string[] = [];

    for (const [start, end] of this.ranges(lo, hi, (i) => symbol(this.tokens[i], ","))) {
      const name = identifierText(this.tokens[start]);

      if (end !== start + 1 || name === undefined) return undefined;
      names.push(name);
    }

    return names;
  }

  private tailAt(i: number) {
    if (!this.keyword(i, TAIL)) return false;

    if (word(this.tokens[i], "group", "order")) return word(this.tokens[i + 1], "by");

    if (word(this.tokens[i], "window")) return word(this.tokens[i + 2], "as");

    return !word(this.tokens[i], "for") || this.mode === "mysql";
  }

  private select(lo: number, hi: number, depth: number): Select | undefined {
    if (!word(this.tokens[lo], "select")) return undefined;
    let from = hi;
    let tail = hi;
    const modifier = this.tokens[lo + 1];

    const distinct =
      word(modifier, "distinct", "all") || (this.mode === "mysql" && word(modifier, "distinctrow"));

    const start = lo + (distinct ? 2 : 1);

    for (const i of this.level(start, hi)) {
      if (this.keyword(i, ["from"]) && from === hi) from = i;

      if (this.tailAt(i)) {
        tail = i;
        break;
      }
    }

    const items = this.ranges(start, Math.min(from, tail), (i) => symbol(this.tokens[i], ","));

    const fromClause =
      from === hi ? { sources: [], predicates: [] } : this.from(from + 1, tail, depth);

    if (fromClause === undefined || items.some(([a, b]) => a >= b)) return undefined;
    const predicates = this.predicates(tail, hi, fromClause.predicates);

    return {
      items: items.map(([a, b]) => this.tokens.slice(a, b)),
      sources: fromClause.sources,
      predicates,
    };
  }

  private predicates(tail: number, hi: number, joins: ReadonlyArray<Tokens>) {
    if (tail === hi) return joins;

    if (!word(this.tokens[tail], "where")) return undefined;

    for (const i of this.level(tail + 1, hi)) if (this.tailAt(i)) return undefined;

    return [...joins, this.tokens.slice(tail + 1, hi)];
  }

  private joinAt(i: number) {
    let next = i;

    while (next - i < 4 && word(this.tokens[next], ...JOIN_PREFIX)) next++;

    return word(this.tokens[next], ...JOIN) ? next : undefined;
  }

  private afterOn(lo: number, hi: number) {
    for (const i of this.level(lo, hi))
      if (
        !symbol(this.tokens[i - 1], ".") &&
        (symbol(this.tokens[i], ",") || this.joinAt(i) !== undefined)
      )
        return i;

    return hi;
  }

  private from(lo: number, hi: number, depth: number): From | undefined {
    if (depth >= DEPTH || hi <= lo) return undefined;
    const sources: Source[] = [];
    const predicates: Tokens[] = [];
    let next = { at: lo, natural: false };
    let grouped = false;

    while (next.at < hi) {
      const part = this.joinedFactor(next.at, hi, depth, next.natural);

      if (part === undefined) return undefined;

      if (part.sources.some((source) => source.merge !== undefined) && grouped) return undefined;

      for (const source of part.sources) sources.push(source);

      for (const predicate of part.predicates) predicates.push(predicate);
      grouped ||= part.grouped === true;

      if (part.at === hi) return { at: hi, sources, predicates, grouped };
      const join = this.nextJoin(part.at);

      if (join === undefined) return undefined;
      next = join;
    }

    return undefined;
  }

  private nextJoin(at: number) {
    if (symbol(this.tokens[at], ",")) return { at: at + 1, natural: false };
    const join = this.joinAt(at);

    if (join === undefined) return undefined;
    const natural = this.tokens.slice(at, join).some((token) => word(token, "natural"));

    return { at: join + 1, natural };
  }

  private joinedFactor(lo: number, hi: number, depth: number, natural: boolean): From | undefined {
    const factor = this.factor(lo, hi, depth);

    if (factor === undefined) return undefined;

    if (word(this.tokens[factor.at], "using") || natural) return this.mergedFactor(factor, natural);

    if (!word(this.tokens[factor.at], "on")) return factor;
    const at = this.afterOn(factor.at + 1, hi);

    return {
      ...factor,
      at,
      predicates: [...factor.predicates, this.tokens.slice(factor.at + 1, at)],
    };
  }

  private mergedFactor(factor: From, natural: boolean): From | undefined {
    const { at, sources, grouped } = factor;

    if (grouped === true || sources.length !== 1) return undefined;

    if (natural) return { ...factor, sources: [{ ...sources[0]!, merge: "natural" }] };
    const close = this.ends.get(at + 1);
    const names = close === undefined ? undefined : this.columnNames(at + 2, close);

    return close === undefined || names === undefined
      ? undefined
      : { ...factor, at: close + 1, sources: [{ ...sources[0]!, merge: names }] };
  }

  private alias(at: number) {
    if (word(this.tokens[at], "as")) {
      const name = this.tableName(at + 1);

      return name === undefined ? undefined : { name, at: at + 2 };
    }

    const token = this.tokens[at];
    const name = word(token, ...NOT_ALIAS) ? undefined : this.tableName(at);

    return { name, at: at + (name === undefined ? 0 : 1) };
  }

  private factor(at: number, hi: number, depth: number): From | undefined {
    const close = this.ends.get(at);

    if (close === undefined) return this.table(at);

    if (close >= hi) return undefined;
    const query = this.query(at + 1, close, depth + 1);
    const alias = this.alias(close + 1);

    if (alias === undefined) return undefined;

    if (query !== undefined) {
      const name = alias.name ?? (this.mode === "sqlite" ? "" : undefined);

      return name === undefined
        ? undefined
        : { at: alias.at, sources: [{ alias: name, query }], predicates: [] };
    }

    if (alias.at !== close + 1 || word(this.tokens[at + 1], "select", "with", "values"))
      return undefined;
    const group = this.from(at + 1, close, depth + 1);

    if (group === undefined || group.sources.some((source) => source.merge !== undefined))
      return undefined;

    return { ...group, at: close + 1, grouped: true };
  }

  private table(at: number): From | undefined {
    const first = this.tableName(at);

    if (first === undefined || word(this.tokens[at], "lateral", "values")) return undefined;
    const schema = symbol(this.tokens[at + 1], ".") ? first : undefined;
    const table = schema === undefined ? first : this.tableName(at + 2);
    const end = at + (schema === undefined ? 1 : 3);

    if (table === undefined) return undefined;

    if (symbol(this.tokens[end], "(")) return this.metadata(table, schema, at, end);
    const alias = this.alias(end);

    if (alias === undefined) return undefined;
    const after = this.indexHints(alias.at);

    return {
      at: after,
      sources: [{ schema, table, alias: alias.name ?? table, span: this.span(at, after) }],
      predicates: [],
    };
  }

  private span(start: number, end: number): SourceSpan {
    return { start: this.tokens[start]!.start, end: this.tokens[end - 1]!.end };
  }

  private metadata(
    table: string,
    schema: string | undefined,
    start: number,
    open: number
  ): From | undefined {
    if (
      this.mode !== "sqlite" ||
      schema !== undefined ||
      !table.toLowerCase().startsWith("pragma_")
    )
      return undefined;
    const close = this.ends.get(open);

    const parameter = this.tokens[open + 1];

    if (close !== open + 2 || parameter?.kind !== "literal" || parameter.text === undefined)
      return undefined;
    const alias = this.alias(close + 1);

    return alias === undefined
      ? undefined
      : {
          at: alias.at,
          sources: [
            {
              alias: alias.name ?? table,
              metadata: table,
              argument: parameter.text,
              span: this.span(start, alias.at),
            },
          ],
          predicates: [],
        };
  }

  private tableName(at: number) {
    const token = this.tokens[at];

    if (this.mode === "sqlite" && token?.kind === "literal") return token.text;

    if (this.mode === "postgres" && token?.kind === "word")
      return identifierText(token)?.toLowerCase();

    return identifierText(token);
  }

  private indexHints(start: number) {
    let at = start;

    while (this.mode === "mysql" && word(this.tokens[at], ...HINT)) {
      if (!word(this.tokens[at + 1], "index", "key")) break;
      const next = at + 2;

      const open = word(this.tokens[next], "for")
        ? next + (word(this.tokens[next + 1], "join") ? 2 : 3)
        : next;

      const close = this.ends.get(open);

      if (close === undefined) break;
      at = close + 1;
    }

    return at;
  }
}

/** View definitions are SELECT text in MySQL and CREATE VIEW statements in SQLite. */
export const readProjection = (tokens: Tokens, engine: Mode, view: boolean): Query | undefined => {
  const ends = brackets(tokens);

  if (ends === undefined) return undefined;
  const hi = tokens.length - (symbol(tokens.at(-1), ";") ? 1 : 0);
  let lo = 0;

  if (view && engine === "sqlite") {
    const as = tokens.findIndex((token) => word(token, "as"));

    if (!word(tokens[0], "create") || as < 0) return undefined;
    lo = as + 1;
  }

  return new Projection(tokens, ends, engine).query(lo, hi);
};

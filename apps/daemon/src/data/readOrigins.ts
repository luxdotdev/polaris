/** Positive, positional column origins for drivers without an original column name (ADR 0091). */
import {
  identifierText,
  readProjection,
  type Query,
  type Select,
  type Source,
  type Tokens,
} from "./readProjection.ts";
import { symbol, word } from "./readShape.ts";
import type { ReadToken } from "./readTokens.ts";
import type { ReadRelation } from "./readVisibility.ts";

type Engine = "mysql" | "sqlite";

interface Origin {
  readonly name?: string | undefined;
  readonly safe: boolean;
  readonly untraced?: boolean | undefined;
  readonly explicitOnly?: boolean | undefined;
  /** The engine may spell an unaliased expression differently inside a derived table. */
  readonly displayOnly?: boolean;
}

type Origins = ReadonlyArray<Origin>;

interface Ctes {
  readonly named: ReadonlyMap<string, Origins | undefined>;
  readonly parent?: Ctes | undefined;
}

function cteBinding(ctes: Ctes | undefined, name: string) {
  for (let scope = ctes; scope !== undefined; scope = scope.parent)
    if (scope.named.has(name)) return binding(scope.named.get(name));

  return undefined;
}

interface Binding {
  readonly columns: Origins | undefined;
  readonly byName: ReadonlyMap<string, Origin | null>;
  readonly unnamed: boolean;
  readonly schema: string | undefined;
}

const UNKNOWN: Origin = { safe: false, untraced: true };

const WIDTH = 4096;

const fold = (name: string) => name.replace(/[A-Z]/g, (char) => char.toLowerCase());

const key = (schema: string, table: string) => `${schema}\0${table}`;

function mysqlLabel(label: string) {
  let i = 0;

  while (i < label.length && (label.charCodeAt(i) <= 32 || label.charCodeAt(i) === 127)) i++;

  return label.slice(i);
}

const sameOutput = (actual: string, expected: string | undefined) =>
  expected !== undefined && fold(actual) === fold(expected);

export const untracedResult = (width: number) => ({
  columns: Array.from({ length: width }, () => true),
  untraced: width > 0,
});

export function visibilityFromOrigins(names: ReadonlyArray<string>, origins: Origins | undefined) {
  if (names.length !== origins?.length) return untracedResult(names.length);
  let untraced = false;

  const columns = names.map((name, i) => {
    const origin = origins[i]!;
    const agrees = sameOutput(name, origin.name);
    untraced ||= !agrees || origin.untraced === true;

    return !agrees || !origin.safe;
  });

  return { columns, untraced };
}

/** A duplicate name is not a usable origin, even when the first matching column is safe. */
function unique<V>(map: Map<string, V | null>, name: string, value: V) {
  map.set(name, map.has(name) ? null : value);
}

function binding(columns: Origins | undefined, schema?: string): Binding {
  const byName = new Map<string, Origin | null>();
  let unnamed = columns === undefined;

  for (const col of columns ?? []) {
    if (col.name === undefined) unnamed = true;
    else unique(byName, fold(col.name), col);
  }

  return { columns, byName, unnamed, schema };
}

class Scope {
  constructor(private readonly engine: Engine) {}

  readonly bindings = new Map<string, Binding | null>();
  readonly ordered: Binding[] = [];
  readonly all = new Map<string, Origin | null>();
  private unnamed = false;

  add(alias: string, source: Binding) {
    if (alias !== "") unique(this.bindings, fold(alias), source);
    this.ordered.push(source);
    this.unnamed ||= source.unnamed;

    for (const [name, col] of source.byName)
      if (col === null) this.all.set(name, null);
      else unique(this.all, name, col);
  }

  qualified(path: ReadonlyArray<string>) {
    const source = this.bindings.get(fold(path.at(-1)!));

    if (path.length === 1 || source?.schema === path[0]) return source;

    return this.engine === "sqlite" && source?.schema === fold(path[0]!) ? source : undefined;
  }

  column(path: ReadonlyArray<string>) {
    const name = fold(path.at(-1)!);

    if (path.length === 1) return this.unnamed ? undefined : this.all.get(name);
    const source = this.qualified(path.slice(0, -1));

    return source?.unnamed === false ? source.byName.get(name) : undefined;
  }
}

/** SQLite names repeated columns of derived tables `x:1`, `x:2`, and so on. */
function distinctSqlite(columns: Origins): Origins {
  const used = new Set<string>();
  const numbered = new Set<string>();

  return columns.map((col) => {
    if (col.name === undefined) return col;
    const name = fold(col.name);
    const duplicate = used.has(name);
    used.add(name);

    if (!duplicate) return col;

    // Only the first generated suffix is stable when a name already includes a suffix.
    if (numbered.has(name) || /:\d+$/.test(name) || used.has(`${name}:1`)) return UNKNOWN;
    numbered.add(name);
    used.add(`${name}:1`);

    return { ...col, name: `${col.name}:1` };
  });
}

const NON_COLUMNS = ["null", "true", "false", "current_date", "current_time", "current_timestamp"];

const UNARY_BUILTINS = ["count", "min", "max", "sum", "avg", "total", "upper", "lower"];

function pathOf(tokens: Tokens) {
  if (tokens.length === 0 || tokens.length > 5 || tokens.length % 2 === 0) return undefined;

  if (tokens.length === 1 && word(tokens[0], ...NON_COLUMNS)) return undefined;
  const path: string[] = [];

  for (let i = 0; i < tokens.length; i += 2) {
    const name = identifierText(tokens[i]);

    if (name === undefined || (i > 0 && !symbol(tokens[i - 1], "."))) return undefined;
    path.push(name);
  }

  return path;
}

const DATE_UNITS = [
  "year",
  "quarter",
  "month",
  "week",
  "day",
  "hour",
  "minute",
  "second",
  "microsecond",
];

function argument(fn: ReadToken, args: Tokens) {
  if (word(fn, ...UNARY_BUILTINS)) return pathOf(args);

  if (word(fn, "extract") && word(args[0], ...DATE_UNITS) && word(args[1], "from"))
    return pathOf(args.slice(2));

  if (
    word(fn, "trim") &&
    word(args[0], "both", "leading", "trailing") &&
    args[1]?.kind === "literal" &&
    word(args[2], "from")
  )
    return pathOf(args.slice(3));

  return undefined;
}

function expression(tokens: Tokens, scope: Scope): Origin {
  const path = pathOf(tokens);

  if (path !== undefined)
    return { ...(scope.column(path) ?? UNKNOWN), name: path.at(-1), explicitOnly: false };

  if (!symbol(tokens[1], "(") || !symbol(tokens.at(-1), ")")) return UNKNOWN;
  const args = tokens.slice(2, -1);
  const fn = tokens[0]!;

  if (word(fn, "count") && args.length === 1 && symbol(args[0], "*"))
    return { name: "count(*)", safe: true, displayOnly: true };
  const arg = argument(fn, args);

  if (arg === undefined) return UNKNOWN;

  return {
    ...(scope.column(arg) ?? UNKNOWN),
    name: `${fn.lower}(${arg.join(".")})`,
    displayOnly: true,
    explicitOnly: false,
  };
}

function itemOrigin(item: Tokens, scope: Scope, engine: Engine): Origin {
  const last = item.at(-1);
  const label = identifierText(last) ?? (last?.kind === "literal" ? last.text : undefined);
  const explicit = word(item.at(-2), "as");
  const bare = item.length > 1 && !symbol(item.at(-2), ".");

  if (label === undefined || (!explicit && !bare)) return expression(item, scope);
  const body = expression(item.slice(0, explicit ? -2 : -1), scope);

  if (!explicit && (body.name === undefined || word(last, "isnull", "notnull"))) return UNKNOWN;

  return { ...body, name: engine === "mysql" ? mysqlLabel(label) : label, displayOnly: false };
}

function starSources(item: Tokens, scope: Scope) {
  if (!symbol(item.at(-1), "*")) return undefined;

  if (item.length === 1) return scope.ordered;

  if (!symbol(item.at(-2), ".")) return undefined;
  const path = pathOf(item.slice(0, -2));

  return path === undefined || path.length > 2 ? undefined : [scope.qualified(path)];
}

function expandStar(output: Origin[], sources: ReadonlyArray<Binding | null | undefined>) {
  if (sources.length === 0) return false;

  for (const source of sources) {
    if (source?.columns === undefined) return false;

    for (const col of source.columns) {
      if (col.explicitOnly !== true) output.push(col);

      if (output.length > WIDTH) return false;
    }
  }

  return true;
}

function project(items: Select["items"], scope: Scope, engine: Engine): Origins | undefined {
  const output: Origin[] = [];

  for (const item of items) {
    const stars = starSources(item, scope);

    if (stars === undefined) output.push(itemOrigin(item, scope, engine));
    else if (!expandStar(output, stars)) return undefined;

    if (output.length > WIDTH) return undefined;
  }

  return output;
}

function combine(first: Origins, next: Origins | undefined): Origins | undefined {
  if (next?.length !== first.length) return undefined;

  return first.map((origin, i) => ({
    ...origin,
    safe: origin.safe && next[i]!.safe,
    untraced: origin.untraced || next[i]!.untraced,
  }));
}

export class ReadOrigins {
  private readonly qualified = new Map<string, ReadRelation | null>();
  private readonly unqualified = new Map<string, ReadRelation | null>();

  constructor(
    private readonly engine: Engine,
    private readonly schema: string | undefined,
    relations: ReadonlyArray<ReadRelation>
  ) {
    for (const relation of relations) {
      const name = this.tableKey(relation.name);
      unique(this.unqualified, name, relation);
      unique(this.qualified, key(relation.schema ?? "main", name), relation);
    }
  }

  trace(
    tokens: Tokens,
    hidden: (relation: ReadRelation) => ReadonlySet<string>,
    view?: ReadRelation
  ) {
    const query = readProjection(tokens, this.engine, view !== undefined);

    return query === undefined
      ? undefined
      : this.query(query, undefined, view?.schema ?? this.schema, hidden);
  }

  private tableKey(name: string) {
    return this.engine === "sqlite" ? fold(name) : name;
  }

  private query(
    query: Query,
    inherited: Ctes | undefined,
    schema: string | undefined,
    hidden: Hidden
  ): Origins | undefined {
    const ctes = this.ctes(query, inherited, schema, hidden);
    let output: Origins | undefined;

    for (const [i, arm] of query.arms.entries()) {
      const next = this.select(arm, ctes, schema, hidden);
      output = i === 0 ? next : combine(output!, next);

      if (output === undefined) return undefined;
    }

    return output;
  }

  private ctes(
    query: Query,
    inherited: Ctes | undefined,
    schema: string | undefined,
    hidden: Hidden
  ): Ctes | undefined {
    if (query.ctes.length === 0) return inherited;
    const named = new Map<string, Origins | undefined>();
    const ctes = { named, parent: inherited };

    // An unresolved CTE never falls back to a real table of the same name.
    for (const cte of query.ctes) named.set(fold(cte.name), undefined);

    for (const cte of query.ctes) {
      const output = this.query(cte.query, ctes, schema, hidden);
      const columns = cte.columns;

      const origins =
        columns === undefined
          ? this.derived(output)
          : output?.length === columns.length
            ? output.map((col, i) => ({ ...col, name: columns[i], displayOnly: false }))
            : undefined;

      named.set(fold(cte.name), origins);
    }

    return ctes;
  }

  private derived(columns: Origins | undefined) {
    const named = columns?.map((col) => (col.displayOnly === true ? UNKNOWN : col));

    return named === undefined || this.engine === "mysql" ? named : distinctSqlite(named);
  }

  private source(
    source: Source,
    ctes: Ctes | undefined,
    schema: string | undefined,
    hidden: Hidden
  ): Binding {
    if ("query" in source)
      return binding(this.derived(this.query(source.query, ctes, schema, hidden)));
    const cte = source.schema === undefined ? cteBinding(ctes, fold(source.table)) : undefined;

    if (cte !== undefined) return cte;
    const within = source.schema ?? schema;
    const table = this.tableKey(source.table);

    const relation =
      within === undefined
        ? this.unqualified.get(table)
        : this.qualified.get(key(this.engine === "sqlite" ? fold(within) : within, table));

    if (!relation) return binding(undefined);
    const unsafe = hidden(relation);

    const columns = relation.columns.map((col) => ({
      name: col.name,
      safe: !unsafe.has(col.name.toLowerCase()),
      explicitOnly: col.explicitOnly,
    }));

    return binding(columns, relation.schema ?? "main");
  }

  private select(arm: Select, ctes: Ctes | undefined, schema: string | undefined, hidden: Hidden) {
    const scope = new Scope(this.engine);

    for (const source of arm.sources)
      scope.add(source.alias, this.source(source, ctes, schema, hidden));

    return project(arm.items, scope, this.engine);
  }
}

type Hidden = (relation: ReadRelation) => ReadonlySet<string>;

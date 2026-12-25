/** Positive, positional column origins for drivers without an original column name (ADR 0091). */
import {
  identifierText,
  readProjection,
  type JoinColumns,
  type Query,
  type Select,
  type Source,
  type Tokens,
} from "./readProjection.ts";
import { nonAscii, symbol, word } from "./readShape.ts";
import { both, proveExpression, reference, type Engine, type Proof } from "./readExpression.ts";
import type { ReadRelation } from "./readVisibility.ts";
import { sqlitePragmaFacts } from "./sqlite/catalogFacts.ts";

interface Origin {
  readonly name?: string | undefined;
  readonly safe: boolean;
  readonly untraced?: boolean | undefined;
  readonly explicitOnly?: boolean | undefined;
  readonly outputLabel?: string | undefined;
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

const proofOf = (origin: Origin | null | undefined): Proof =>
  origin == null || origin.untraced === true ? "unknown" : origin.safe ? "safe" : "hidden";

class Scope {
  constructor(
    private readonly engine: Engine,
    private readonly outer: Scope | undefined,
    private readonly nameKey: (name: string) => string
  ) {}

  readonly bindings = new Map<string, Binding | null>();
  readonly ordered: Binding[] = [];
  readonly all = new Map<string, Origin | null>();
  private unnamed = false;
  private nonAsciiColumns = false;
  private nonAsciiAliases = false;
  merged = false;
  joinProof: Proof = "safe";

  add(alias: string, source: Binding, merge: JoinColumns | undefined) {
    if (alias !== "") unique(this.bindings, this.nameKey(alias), source);
    this.nonAsciiAliases ||= nonAscii(alias);
    this.ordered.push(source);
    this.unnamed ||= source.unnamed;
    this.merged ||= merge !== undefined;
    const using = merge === "natural" || merge === undefined ? undefined : new Set(merge.map(fold));

    for (const [name, col] of source.byName) {
      this.nonAsciiColumns ||= nonAscii(name);

      if (
        using?.delete(name) ||
        (merge === "natural" &&
          col?.outputLabel === undefined &&
          this.all.get(name)?.outputLabel === undefined &&
          this.all.has(name))
      )
        this.merge(name, col);
      else if (col === null) this.all.set(name, null);
      else unique(this.all, name, col);
    }

    for (const name of using ?? []) this.merge(name, null);
  }

  private merge(name: string, right: Origin | null) {
    const proof = both(proofOf(this.all.get(name)), proofOf(right));
    this.joinProof = both(this.joinProof, proof);
    this.all.set(name, { name, safe: proof === "safe", untraced: proof === "unknown" });
  }

  get complete() {
    return !this.unnamed;
  }

  qualified(path: ReadonlyArray<string>): Binding | null | undefined {
    if (this.engine === "mysql" && (this.nonAsciiAliases || path.some(nonAscii))) return null;
    const alias = this.nameKey(path.at(-1)!);
    const source = this.bindings.get(alias);

    if (source === undefined) return this.outer?.qualified(path);

    if (path.length === 1) return source;

    return source?.schema !== undefined && this.nameKey(source.schema) === this.nameKey(path[0]!)
      ? source
      : undefined;
  }

  column(path: ReadonlyArray<string>): Proof {
    return proofOf(this.lookup(path));
  }

  label(path: ReadonlyArray<string>) {
    return this.lookup(path)?.outputLabel ?? path.at(-1);
  }

  private lookup(path: ReadonlyArray<string>): Origin | null | undefined {
    const name = fold(path.at(-1)!);

    if (this.engine === "mysql" && (this.nonAsciiColumns || path.some(nonAscii))) return undefined;

    if (path.length === 1) {
      if (this.unnamed) return undefined;

      if (!this.all.has(name)) return this.outer?.lookup(path);

      return this.all.get(name);
    }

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

type ExpressionProof = (tokens: Tokens, order?: boolean) => Proof | undefined;

const NOT_NAMES = ["null", "true", "false", "current_date", "current_time", "current_timestamp"];

function origin(proof: Proof, name: string | undefined, displayOnly: boolean): Origin {
  return { name, safe: proof === "safe", untraced: proof === "unknown", displayOnly };
}

function unaliased(item: Tokens, proof: Proof, scope: Scope, sql: string) {
  const ref = reference(item);

  if (ref?.end === item.length && !word(item[0], ...NOT_NAMES))
    return origin(proof, scope.label(ref.path), false);

  return origin(proof, sql.slice(item[0]!.start, item.at(-1)!.end), true);
}

function itemOrigin(
  item: Tokens,
  prove: ExpressionProof,
  scope: Scope,
  engine: Engine,
  sql: string
): Origin {
  const last = item.at(-1);
  const explicit = word(item.at(-2), "as");

  if (!explicit) {
    const proof = prove(item);

    if (proof !== undefined) return unaliased(item, proof, scope, sql);
  }

  const label = identifierText(last) ?? (last?.kind === "literal" ? last.text : undefined);

  if (label === undefined || item.length < 2 || word(last, "isnull", "notnull")) return UNKNOWN;
  const proof = prove(item.slice(0, explicit ? -2 : -1));

  if (proof === undefined && !explicit) return UNKNOWN;

  return origin(proof ?? "unknown", engine === "mysql" ? mysqlLabel(label) : label, false);
}

function starSources(item: Tokens, scope: Scope) {
  if (!symbol(item.at(-1), "*")) return undefined;

  if (item.length === 1) return scope.merged ? [] : scope.ordered;

  if (!symbol(item.at(-2), ".")) return undefined;
  const ref = reference(item);

  return ref?.end !== item.length - 2 ? undefined : [scope.qualified(ref.path)];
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

function project(
  items: Select["items"],
  scope: Scope,
  prove: ExpressionProof,
  engine: Engine,
  sql: string
): Origins | undefined {
  const output: Origin[] = [];

  for (const item of items) {
    const stars = starSources(item, scope);

    if (stars === undefined) output.push(itemOrigin(item, prove, scope, engine, sql));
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
    relations: ReadonlyArray<ReadRelation>,
    foldTableNames = false
  ) {
    this.nameKey = engine === "sqlite" || foldTableNames ? fold : (name) => name;

    for (const relation of relations) {
      const name = this.nameKey(relation.name);
      unique(this.unqualified, name, relation);
      unique(this.qualified, key(this.nameKey(relation.schema ?? "main"), name), relation);
    }
  }

  trace(tokens: Tokens, sql: string, hidden: Hidden, view?: ReadRelation) {
    const query = readProjection(tokens, this.engine, view !== undefined);

    return query === undefined
      ? undefined
      : this.query(query, {
          sql,
          schema: view?.schema ?? this.schema,
          hidden,
          depth: 0,
          strict: false,
        });
  }

  private readonly nameKey: (name: string) => string;

  private query(query: Query, frame: Frame, inherited?: Ctes, outer?: Scope): Origins | undefined {
    if (frame.depth >= 16) return undefined;
    const child = { ...frame, depth: frame.depth + 1 };
    const ctes = this.ctes(query, inherited, child);
    let output: Origins | undefined;

    for (const [i, arm] of query.arms.entries()) {
      const next = this.select(arm, child, ctes, outer);
      output = i === 0 ? next : combine(output!, next);

      if (output === undefined) return undefined;
    }

    return output;
  }

  private ctes(query: Query, inherited: Ctes | undefined, frame: Frame): Ctes | undefined {
    if (query.ctes.length === 0) return inherited;
    const named = new Map<string, Origins | undefined>();
    const ctes = { named, parent: inherited };

    // An unresolved CTE never falls back to a real table of the same name.
    for (const cte of query.ctes) named.set(this.nameKey(cte.name), undefined);

    for (const cte of query.ctes) {
      const output = this.query(cte.query, frame, ctes);
      const columns = cte.columns;

      const origins =
        columns === undefined
          ? this.derived(output)
          : output?.length === columns.length
            ? output.map((col, i) => ({ ...col, name: columns[i], displayOnly: false }))
            : undefined;

      named.set(this.nameKey(cte.name), origins);
    }

    return ctes;
  }

  private derived(columns: Origins | undefined) {
    const named = columns?.map((col) => (col.displayOnly === true ? UNKNOWN : col));

    return named === undefined || this.engine === "mysql" ? named : distinctSqlite(named);
  }

  private source(source: Source, ctes: Ctes | undefined, frame: Frame): Binding {
    if ("query" in source) return binding(this.derived(this.query(source.query, frame, ctes)));

    if ("metadata" in source) {
      const name = source.metadata.toLowerCase();
      const facts = this.unqualified.has(name) ? undefined : sqlitePragmaFacts(name);

      return binding(facts?.map((name) => ({ name, safe: true })));
    }

    const cte =
      source.schema === undefined ? cteBinding(ctes, this.nameKey(source.table)) : undefined;

    if (cte !== undefined) return cte;
    const within = source.schema ?? frame.schema;
    const table = this.nameKey(source.table);

    const relation =
      within === undefined
        ? this.unqualified.get(table)
        : this.qualified.get(key(this.nameKey(within), table));

    return relation ? relationBinding(relation, frame.hidden(relation)) : binding(undefined);
  }

  private select(
    arm: Select,
    frame: Frame,
    ctes: Ctes | undefined,
    outer: Scope | undefined,
    exists = false
  ) {
    const scope = new Scope(this.engine, outer, this.nameKey);

    for (const source of arm.sources)
      scope.add(source.alias, this.source(source, ctes, frame), source.merge);

    const prove: ExpressionProof = (tokens, order) =>
      proveExpression(
        tokens,
        {
          engine: this.engine,
          column: (path) => scope.column(path),
          subquery: (query, exists) => this.subquery(query, frame, ctes, scope, exists),
        },
        order
      );

    if (frame.strict && !safePredicates(arm, scope, prove)) return undefined;

    if (exists && arm.items.length === 1 && starSources(arm.items[0]!, scope) !== undefined)
      return [origin("safe", undefined, false)];

    return project(arm.items, scope, prove, this.engine, frame.sql);
  }

  private subquery(
    tokens: Tokens,
    frame: Frame,
    ctes: Ctes | undefined,
    scope: Scope,
    exists = false
  ): Proof {
    const query = readProjection(tokens, this.engine, false);

    if (query === undefined || frame.depth >= 16) return "unknown";
    const strict = { ...frame, strict: true };

    const result =
      exists && query.ctes.length === 0 && query.arms.length === 1
        ? this.select(query.arms[0]!, { ...strict, depth: frame.depth + 1 }, ctes, scope, true)
        : this.query(query, strict, ctes, scope);

    if (result === undefined || result.length === 0) return "unknown";

    return result.reduce<Proof>((proof, col) => both(proof, proofOf(col)), "safe");
  }
}

function safePredicates(arm: Select, scope: Scope, prove: ExpressionProof) {
  return (
    scope.complete &&
    scope.joinProof === "safe" &&
    arm.predicates?.every((tokens) => prove(tokens) === "safe") === true
  );
}

function relationBinding(relation: ReadRelation, unsafe: ReadonlySet<string>) {
  const columns: Origin[] = relation.columns.map((col) => ({
    name: col.name,
    safe: !unsafe.has(col.name.toLowerCase()),
    explicitOnly: col.explicitOnly,
  }));

  if (relation.rowid === true) {
    const declared = new Set(columns.map(({ name }) => fold(name!)));
    const safe = relation.rowidKey === undefined || !unsafe.has(relation.rowidKey.toLowerCase());

    for (const name of ROWIDS)
      if (!declared.has(name))
        columns.push({
          name,
          safe,
          explicitOnly: true,
          outputLabel: relation.rowidLabel ?? "rowid",
        });
  }

  return binding(columns, relation.schema ?? "main");
}

const ROWIDS = ["rowid", "oid", "_rowid_"];

type Hidden = (relation: ReadRelation) => ReadonlySet<string>;

interface Frame {
  readonly sql: string;
  readonly schema: string | undefined;
  readonly hidden: Hidden;
  readonly depth: number;
  readonly strict: boolean;
}

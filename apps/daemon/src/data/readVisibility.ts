/**
 * Which result columns of an agent's read may show a credential. The driver's column origin decides
 * where there is one; otherwise the statement's own tokens do, and they fail closed (ADR 0091).
 */
import { credentialHead } from "../secrets/credentialNames.ts";
import {
  combines,
  containmentInput,
  fromNames,
  gives,
  isIdentifier,
  looseName,
  plainItem,
  readContainment,
  renamesColumns,
  takesAll,
  wholeRow,
} from "./readShape.ts";
import type { Closed } from "./closedViews.ts";
import { ReadOrigins, untracedResult, visibilityFromOrigins } from "./readOrigins.ts";
import { fromSyntax, readTokens, type ReadMode, type ReadToken } from "./readTokens.ts";
import { credentialColumn, credentialTable } from "./writeRedaction.ts";
import { sqliteSchemaName } from "./sqlite/guard.ts";

/** A table or view a read touches, as its database lists it. */
export interface ReadRelation {
  /** PostgreSQL's table OID, which a result column's origin names. */
  readonly id?: number;
  readonly schema?: string;
  readonly name: string;
  readonly columns: ReadonlyArray<{
    readonly name: string;
    readonly number?: number;
    /** Absent for an ordinary column; null when the generated expression is unavailable. */
    readonly generated?: string | null;
    /** MySQL invisible or SQLite virtual-table hidden columns must be named explicitly. */
    readonly explicitOnly?: boolean;
  }>;
  /** A view's statement, when this user may read it. */
  readonly definition?: string;
  /** SQLite ordinary tables can expose implicit row identities. */
  readonly rowid?: boolean;
  readonly rowidKey?: string;
  readonly rowidLabel?: string;
  /** A view that can't be traced to what it reads: any of its columns may hold a credential. */
  readonly closed?: boolean;
}

export interface ReadCatalog {
  readonly relations: ReadonlyArray<ReadRelation>;
  /** MySQL's default database for unqualified source names. */
  readonly schema?: string;
  /** Something the statement calls may read a table with credentials that it doesn't name. */
  readonly hiddenReads?: boolean;
  /** A view reaches a protected catalog that the query cannot project at its source. */
  readonly catalogView?: boolean;
  /** With `catalogView`, when it is only possible: what this user can't see that may read one. */
  readonly unchecked?: ReadonlyArray<Closed>;
  /** A function the statement calls reads a view that can't be traced. */
  readonly closedReads?: boolean;
  /** Why the closed views can't be traced. */
  readonly closed?: ReadonlyArray<Closed>;
  /** The tables couldn't be listed: only a plain column of one of `tables`, under its own name, is shown. */
  readonly unlisted?: boolean;
  /** With `unlisted`, the OIDs of result columns' origins that are tables and not views. */
  readonly tables?: ReadonlyArray<number>;
  /** PostgreSQL functions that take a whole row, callable as `alias.name`. */
  readonly rowFunctions?: ReadonlyArray<string>;
}

export interface ReadColumn {
  readonly name: string;
  /** PostgreSQL's table OID, 0 for an expression; MySQL gives only a table alias. */
  readonly table?: number | string;
  readonly number?: number;
}

type Tokens = ReadonlyArray<ReadToken>;

/** Built-ins that turn a row into its text, for a statement read without a catalog. */
const ROW_FUNCTIONS = [
  "record_out",
  "to_json",
  "to_jsonb",
  "row_to_json",
  "json_agg",
  "jsonb_agg",
  "array_agg",
];

/** Columns that hold the credential itself in a table named for one: `api_tokens.value`. */
const STORED = /^(?:value|val|key|plain|plaintext|encrypted|ciphertext|hash)$/;

const VAULT = /^(?:vault|keyring|keystore|keychain)$/i;

const storedCredential = (relation: ReadRelation, column: string) =>
  STORED.test(column) &&
  [relation.schema ?? "", relation.name].some((name) => credentialHead(name) || VAULT.test(name));

/** As written and without punctuation, so `"pass.word"` reads as Data output's own name check does. */
const spellings = (name: string) => [name, name.replace(/[^\p{L}\p{N}_]/gu, "")];

const mentions = (name: string) => spellings(name).some(credentialColumn);

const heads = (name: string) => spellings(name).some(credentialHead);

const words = (token: ReadToken) =>
  token.kind === "literal" ? token.lower.split(/[^\p{L}\p{N}_-]+/u) : [token.lower];

/** The statement names a credential: a column, a table, or a key in a literal (`->>'password'`). */
export const namesCredential = (tokens: Tokens) =>
  tokens.some(
    (token) =>
      token.kind !== "symbol" &&
      words(token).some(
        (name) => name !== "" && (mentions(name) || credentialTable({ table: name }))
      )
  );

const identifiers = (tokens: Tokens) =>
  new Set(
    tokens
      // SQLite reads `FROM 'users'` as a name.
      .filter((token) => isIdentifier(token) || token.clause === "from" || token.text !== undefined)
      .map((token) => token.lower)
  );

function generationInputs(expression: string | null, mode: ReadMode) {
  const tokens = expression === null ? undefined : readTokens(expression, mode);

  return tokens === undefined || tokens.length === 0 || namesCredential(tokens)
    ? undefined
    : tokens.filter(isIdentifier).map(({ lower }) => lower);
}

function generatedCredentials(
  relation: ReadRelation,
  named: ReadonlyArray<string>,
  mode: ReadMode
) {
  const hidden = new Set(named);
  const dependents = new Map<string, string[]>();

  for (const { name, generated } of relation.columns) {
    if (generated === undefined) continue;
    const column = name.toLowerCase();
    const inputs = generationInputs(generated, mode);

    if (inputs === undefined) {
      hidden.add(column);
      continue;
    }

    for (const lower of inputs) {
      const usedBy = dependents.get(lower) ?? [];
      usedBy.push(column);
      dependents.set(lower, usedBy);

      if (storedCredential(relation, lower)) hidden.add(column);
    }
  }

  for (const column of hidden)
    for (const dependent of dependents.get(column) ?? []) hidden.add(dependent);

  return hidden;
}

function indexRelation(index: Map<string, ReadRelation[]>, name: string, relation: ReadRelation) {
  const named = index.get(name) ?? [];
  named.push(relation);
  index.set(name, named);
}

/** The columns of each relation that hold a credential, a view's read from its definition. */
export class Credentials {
  readonly #catalog: ReadCatalog | undefined;
  readonly #mode: ReadMode;
  readonly #origins: ReadOrigins | undefined;
  readonly #hidden = new Map<ReadRelation, ReadonlySet<string>>();
  readonly #byName = new Map<string, ReadRelation[]>();
  readonly #byLooseName = new Map<string, ReadRelation[]>();

  constructor(catalog: ReadCatalog | undefined, mode: ReadMode) {
    this.#catalog = catalog;
    this.#mode = mode;
    const relations = catalog?.relations ?? [];
    this.#origins =
      mode.engine === "postgres"
        ? undefined
        : new ReadOrigins(
            mode.engine,
            catalog?.schema,
            relations,
            mode.engine === "mysql" && mode.foldTableNames === true
          );

    for (const relation of relations) {
      indexRelation(this.#byName, relation.name.toLowerCase(), relation);

      if (this.#origins !== undefined)
        indexRelation(this.#byLooseName, looseName(relation.name), relation);
    }
  }

  /** Lower-case names of the relation's columns to hide, whatever they are shown as. */
  of(relation: ReadRelation, depth = 0): ReadonlySet<string> {
    const known = this.#hidden.get(relation);

    if (known) return known;
    const names = relation.columns.map((column) => column.name.toLowerCase());

    if (this.#origins !== undefined && depth >= 16) return new Set(names);

    if (relation.closed === true) {
      this.#hidden.set(relation, new Set(names));

      return this.#hidden.get(relation)!;
    }

    const schema = this.#mode.engine === "sqlite" && sqliteSchemaName(relation.name);

    const named = names.filter(
      (name) => (schema && name === "sql") || heads(name) || storedCredential(relation, name)
    );

    if (relation.definition === undefined) {
      const hidden = generatedCredentials(relation, named, this.#mode);
      this.#hidden.set(relation, hidden);

      return hidden;
    }

    // Re-entering a view through its dependencies is not a proof of its origins.
    this.#hidden.set(relation, new Set(this.#origins === undefined ? named : names));
    const tokens = readTokens(relation.definition, this.#mode);

    const hidden =
      this.#origins === undefined
        ? hiddenByTokens(tokens, names, this.#mode, this.#catalog, this)
        : this.withoutOrigins(
            tokens,
            relation.columns.map((col) => col.name),
            relation.definition,
            { view: relation, depth }
          ).columns;

    const all = new Set([...named, ...names.filter((_, i) => hidden[i])]);
    this.#hidden.set(relation, all);

    return all;
  }

  /** The relations the tokens name. */
  named(tokens: Tokens) {
    const used = identifiers(tokens);

    return [...used].flatMap((name) => this.#byName.get(name) ?? []);
  }

  /** A MySQL or SQLite column is shown only with a proof once the read reaches a credential. */
  withoutOrigins(
    tokens: Tokens | undefined,
    names: ReadonlyArray<string>,
    sql: string,
    options?: { view?: ReadRelation; depth?: number; width?: number }
  ) {
    const { view, depth = 0, width = names.length } = options ?? {};

    if (tokens === undefined || this.#catalog?.unlisted === true)
      return untracedResult(names.length);
    const input = containmentInput(tokens, sql, this.#mode, view !== undefined);

    if (input === undefined) return untracedResult(names.length);
    const catalog = this.#catalog;
    const { sources, hidden } = this.containmentNames(input.spellings, view, depth);

    const sensitive = (name: string) => {
      const folded = looseName(name);

      return hidden.has(folded) || mentions(folded) || heads(folded);
    };

    const risk =
      catalog?.hiddenReads === true ||
      catalog?.closedReads === true ||
      namesCredential(tokens) ||
      input.spellings.some(sensitive) ||
      hidden.size > 0;

    if (!risk && catalog !== undefined) return { columns: names.map(() => false), untraced: false };

    if (width !== names.length) return untracedResult(names.length);
    const veto = readContainment(input, this.#mode, names, sensitive, sources);

    if (veto === undefined) return untracedResult(names.length);

    const traced = visibilityFromOrigins(
      names,
      this.#origins?.trace(tokens, sql, (relation) => this.of(relation, depth + 1), view)
    );

    return {
      columns: traced.columns.map((hidden, i) => hidden || veto[i] === true),
      untraced: traced.untraced || veto.some((hidden, i) => hidden && !traced.columns[i]),
    };
  }

  private containmentNames(
    spellings: ReadonlyArray<string>,
    view: ReadRelation | undefined,
    depth: number
  ) {
    const sources = new Set<string>();
    const hidden = new Set<string>();

    for (const relation of this.containmentRelations(spellings, view)) {
      const unsafe = this.of(relation, depth + 1);

      if (unsafe.size > 0) sources.add(looseName(relation.name));

      for (const column of unsafe) hidden.add(looseName(column));

      if (relation.rowidKey !== undefined && unsafe.has(relation.rowidKey.toLowerCase()))
        for (const alias of ["rowid", "oid", "_rowid_"]) hidden.add(alias);
    }

    return { sources, hidden };
  }

  private *containmentRelations(spellings: ReadonlyArray<string>, view: ReadRelation | undefined) {
    const used = new Set(spellings.map(looseName));
    const seen = new Set(view === undefined ? [] : [view]);

    for (const name of used) {
      for (const relation of this.#byLooseName.get(name) ?? []) {
        if (seen.has(relation)) continue;
        seen.add(relation);
        yield relation;

        for (const name of this.containmentDependencies(relation)) used.add(name);
      }
    }
  }

  private containmentDependencies(relation: ReadRelation) {
    if (relation.definition === undefined) return [];
    const tokens = readTokens(relation.definition, this.#mode) ?? [];

    return tokens.flatMap((token) =>
      token.kind === "symbol" ? [] : [looseName(token.text ?? token.lower)]
    );
  }

  /** A credential may reach a column that the statement gives another name or no name. */
  spreads(tokens: Tokens) {
    const { unlisted, hiddenReads, closedReads } = this.#catalog ?? {};

    if (unlisted === true || hiddenReads === true || closedReads === true) return true;

    if (namesCredential(tokens)) return true;
    const relations = this.named(tokens);
    const used = identifiers(tokens);

    if (relations.some((relation) => [...this.of(relation)].some((name) => used.has(name))))
      return true;

    return (
      (this.#catalog === undefined || relations.some((relation) => this.of(relation).size > 0)) &&
      (wholeRow(tokens, fromNames(tokens), this.#catalog?.rowFunctions ?? ROW_FUNCTIONS) ||
        renamesColumns(tokens, fromSyntax(this.#mode)) ||
        (combines(tokens) && takesAll(tokens)))
    );
  }
}

/** PostgreSQL's view definitions and fallback when the catalog is unavailable. */
function hiddenByTokens(
  tokens: Tokens | undefined,
  names: ReadonlyArray<string>,
  mode: ReadMode,
  catalog: ReadCatalog | undefined,
  credentials: Credentials
): ReadonlyArray<boolean> {
  if (tokens === undefined) return names.map(() => true);
  const relations = credentials.named(tokens);
  const unsafe = new Set(relations.flatMap((relation) => [...credentials.of(relation)]));
  const spreads = credentials.spreads(tokens);
  const unreadable = combines(tokens) || renamesColumns(tokens, fromSyntax(mode));
  const all = takesAll(tokens);
  const rowFunctions = catalog?.rowFunctions ?? ROW_FUNCTIONS;

  const listed = new Set(
    (catalog?.relations ?? []).flatMap((relation) =>
      relation.columns.map((column) => column.name.toLowerCase())
    )
  );

  return names.map((name) => {
    const lower = name.toLowerCase();

    // SQLite numbers a repeated column of a subquery: `p:1`.
    const listedAs = lower.replace(/:\d+$/, "");

    if (unsafe.has(lower) || unsafe.has(listedAs)) return true;

    if (!spreads) return false;

    if (unreadable) return true;

    const at = tokens.flatMap((token, i) =>
      token.kind !== "symbol" && (token.lower === lower || token.lower === listedAs) ? [i] : []
    );

    if (rowFunctions.includes(lower) || at.some((i) => gives(tokens, i))) return true;

    return (
      !at.some((i) => plainItem(tokens, i)) && !(all && (listed.has(lower) || listed.has(listedAs)))
    );
  });
}

/** Whether a column the driver traced to a relation's own column holds a credential. */
const hiddenByOrigin = (relation: ReadRelation, column: ReadColumn, credentials: Credentials) => {
  // A whole row has the table's OID and no column number; a system column's is negative.
  if (column.number === 0) return credentials.of(relation).size > 0;

  if ((column.number ?? 0) < 0) return false;
  const origin = relation.columns.find((item) => item.number === column.number);

  if (origin === undefined) return true;

  return (
    credentials.of(relation).has(origin.name.toLowerCase()) ||
    (mentions(origin.name) && origin.name !== column.name)
  );
};

function postgresVisibility(
  tokens: Tokens | undefined,
  columns: ReadonlyArray<ReadColumn>,
  mode: ReadMode,
  credentials: Credentials,
  catalog: ReadCatalog | undefined
) {
  if (tokens === undefined) return columns.map(() => true);

  if (catalog === undefined || catalog.unlisted === true) {
    const hidden = hiddenByTokens(
      tokens,
      columns.map((column) => column.name),
      mode,
      catalog,
      credentials
    );

    // Without a list, a plain column may be a view's, which shows a credential under its own name.
    return catalog?.unlisted === true
      ? columns.map(({ table }, i) => hidden[i]! || !catalog.tables?.some((id) => id === table))
      : hidden;
  }

  const spreads = credentials.spreads(tokens);

  return columns.map((column) => {
    const relation = catalog.relations.find((item) => item.id === column.table);

    return relation === undefined ? spreads : hiddenByOrigin(relation, column, credentials);
  });
}

export const untracedNote =
  "Some values are [redacted] because Polaris couldn't trace them to safe columns. Select the columns you need directly from a table or view the database user can see.";

export const resultVisibility = (
  sql: string,
  columns: ReadonlyArray<ReadColumn>,
  mode: ReadMode,
  catalog?: ReadCatalog,
  width = columns.length
) => {
  const tokens = readTokens(sql, mode);
  const credentials = new Credentials(catalog, mode);

  if (mode.engine === "postgres")
    return {
      columns: postgresVisibility(tokens, columns, mode, credentials, catalog),
      untraced: false,
    };

  return credentials.withoutOrigins(
    tokens,
    columns.map((col) => col.name),
    sql,
    { width }
  );
};

/** For each result column, whether to hide its values. */
export const hiddenColumns = (
  ...args: Parameters<typeof resultVisibility>
): ReadonlyArray<boolean> => resultVisibility(...args).columns;

/** Whether a column is hidden only because a view it may come from can't be traced. */
export const hiddenByClosedViews = (
  sql: string,
  columns: ReadonlyArray<ReadColumn>,
  mode: ReadMode,
  catalog: ReadCatalog
): boolean => {
  if ((catalog.closed ?? []).length === 0) return false;

  const fromListedColumns = (relation: ReadRelation) => {
    if (relation.closed !== true) return relation;
    const { closed: _closed, definition: _definition, ...listed } = relation;

    return listed;
  };

  const traced = hiddenColumns(sql, columns, mode, {
    ...catalog,
    closedReads: false,
    // For the note only, assume the missing catalog grants prove the closed relations safe.
    relations: catalog.relations.map(fromListedColumns),
  });

  return hiddenColumns(sql, columns, mode, catalog).some((hidden, i) => hidden && !traced[i]);
};

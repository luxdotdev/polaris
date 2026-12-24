import type { ServerFailure } from "./agentError.ts";
import { DataError } from "@polaris/protocol";
import {
  readProjection,
  type Query,
  type Source,
  type SourceSpan,
  type Tokens,
} from "./readProjection.ts";
import { flatSelectList, isIdentifier, symbol, word } from "./readShape.ts";
import { readTokens, type ReadMode } from "./readTokens.ts";

export const catalogReadRefused = (reason?: string, fix?: string) =>
  new DataError({
    code: "E-DATA-READ-ONLY",
    message: reason ?? "Polaris only shows known schema facts from database catalogs to agents.",
    fix:
      fix ?? "Select documented schema columns directly from a supported catalog, or use describe.",
  });

type NamedSource = Extract<Source, { span: SourceSpan }>;

interface CatalogPolicy {
  /** A token that can name a system catalog. False positives fail closed. */
  readonly watches: (tokens: Tokens, index: number) => boolean;
  /** A safe SELECT for this source, or undefined for a non-catalog source. */
  readonly project: (source: NamedSource) => string | undefined;
  readonly quote: (identifier: string) => string;
  readonly force?: boolean;
  readonly nested?: boolean;
}

interface Edit extends SourceSpan {
  readonly text: string;
}

function apply(sql: string, edits: ReadonlyArray<Edit>) {
  let from = 0;
  let result = "";

  for (const { start, end, text } of edits) {
    result += sql.slice(from, start) + text;
    from = end;
  }

  return result + sql.slice(from);
}

function nameKey(name: string, mode: ReadMode) {
  if (mode.engine === "sqlite" || (mode.engine === "mysql" && mode.foldTableNames === true))
    return name.toLowerCase();

  return name;
}

interface Found {
  /** Where a CTE is named, by its own definition or a source that reads it. */
  readonly local: SourceSpan[];
  /** Aliases the statement gives a source, other than the source's own name. */
  readonly aliases: string[];
}

function givenAlias(source: Source) {
  const named =
    "table" in source ? source.table : "metadata" in source ? source.metadata : undefined;

  return source.alias === named ? [] : [source.alias];
}

function catalogSources(
  query: Query,
  mode: ReadMode,
  parent: ReadonlySet<string>,
  found: Found
): NamedSource[] {
  const bindings = new Set(parent);
  const sources: NamedSource[] = [];

  if (query.recursive) for (const { name } of query.ctes) bindings.add(nameKey(name, mode));

  for (const cte of query.ctes) {
    found.local.push(cte.span);
    sources.push(...catalogSources(cte.query, mode, bindings, found));
    bindings.add(nameKey(cte.name, mode));
  }

  for (const arm of query.arms)
    for (const source of arm.sources) {
      found.aliases.push(...givenAlias(source));

      if ("query" in source) sources.push(...catalogSources(source.query, mode, bindings, found));
      else if (
        "table" in source &&
        source.schema === undefined &&
        bindings.has(nameKey(source.table, mode))
      )
        found.local.push(source.span);
      else sources.push(source);
    }

  return sources;
}

const inSpan = (start: number, spans: ReadonlyArray<SourceSpan>) =>
  spans.some((span) => start >= span.start && start < span.end);

function watchedTokens(tokens: Tokens, watches: CatalogPolicy["watches"]) {
  return tokens.filter((_, i) => watches(tokens, i));
}

/** After one of these a dotted name is a relation's, whatever the FROM clause's own tracking says. */
const BEFORE_RELATION = "table from join straight_join update into only of in".split(" ");

/** `alias.column` or `alias.*` where an expression stands: never a relation, a call or a longer path. */
const qualifiesColumn = (tokens: Tokens, i: number) =>
  tokens[i]!.clause !== "from" &&
  !symbol(tokens[i - 1], ".") &&
  !word(tokens[i - 1], ...BEFORE_RELATION) &&
  symbol(tokens[i + 1], ".") &&
  (isIdentifier(tokens[i + 2]) || symbol(tokens[i + 2], "*")) &&
  !symbol(tokens[i + 3], ".") &&
  !symbol(tokens[i + 3], "(");

/** An alias that is also a catalog's name would make that name mean two things in one statement. */
function refuseCatalogAlias(aliases: ReadonlyArray<string>, watched: Tokens) {
  const names = new Set(watched.map((token) => token.lower));
  const alias = aliases.find((name) => names.has(name.toLowerCase()));

  if (alias !== undefined)
    throw catalogReadRefused(
      `The alias ${alias} is also the name of a database catalog.`,
      "Give this source another alias."
    );
}

/** Project catalog sources before predicates, joins, and result clipping can read them. */
export function projectCatalog(sql: string, mode: ReadMode, policy: CatalogPolicy) {
  const tokens = readTokens(sql, mode);

  if (tokens === undefined) throw catalogReadRefused();
  const watched = watchedTokens(tokens, policy.watches);

  if (watched.length === 0 && policy.force !== true) return sql;

  if (
    (policy.nested !== true || policy.force === true) &&
    flatSelectList(tokens, mode) === undefined
  )
    throw catalogReadRefused();

  const query = readProjection(tokens, mode.engine, false);

  if (query === undefined || tokens.some((token) => symbol(token, ";"))) throw catalogReadRefused();
  const found: Found = { local: [], aliases: [] };
  const sources = catalogSources(query, mode, new Set(), found);
  refuseCatalogAlias(found.aliases, watched);

  const edits = sources.flatMap((source): Edit[] => {
    const replacement = policy.project(source);

    return replacement === undefined
      ? []
      : [{ ...source.span, text: `(${replacement}) AS ${policy.quote(source.alias)}` }];
  });

  const projected = new Set(
    sources.flatMap((source) =>
      edits.some((edit) => edit.start === source.span.start) ? [source.alias.toLowerCase()] : []
    )
  );

  const qualifiers = new Set(
    tokens.filter((token, i) => projected.has(token.lower) && qualifiesColumn(tokens, i))
  );

  if (
    (edits.length === 0 && policy.force === true) ||
    watched.some(
      (token) =>
        !qualifiers.has(token) && !inSpan(token.start, edits) && !inSpan(token.start, found.local)
    )
  )
    throw catalogReadRefused();

  return apply(
    sql,
    edits.sort((a, b) => a.start - b.start)
  );
}

export const postgresQuote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export const mysqlQuote = (name: string) => `\`${name.replaceAll("`", "``")}\``;

/** Quote only an identifier the caller supplied, never untrusted server error text. */
export function refuseCatalogColumn(failure: ServerFailure, sql: string, mode: ReadMode) {
  if (!["42703", "1054"].includes(String(failure.errno ?? failure.sqlState ?? failure.code)))
    return;

  const field = failure.message?.match(
    /^(?:column (?:"([^"]+)"|([^\s]+)) does not exist|Unknown column '([^']+)')/i
  );

  const name = (field?.[1] ?? field?.[2] ?? field?.[3])?.split(".").at(-1)?.toLowerCase();
  const token = readTokens(sql, mode)?.find((token) => isIdentifier(token) && token.lower === name);

  throw catalogReadRefused(
    token === undefined
      ? undefined
      : `Catalog column ${token.text ?? token.lower} is not available to agents.`
  );
}

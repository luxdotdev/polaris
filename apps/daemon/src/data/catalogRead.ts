import { DataError } from "@polaris/protocol";
import {
  readProjection,
  type Query,
  type Source,
  type SourceSpan,
  type Tokens,
} from "./readProjection.ts";
import { flatSelectList, symbol } from "./readShape.ts";
import { readTokens, type ReadMode } from "./readTokens.ts";

export const catalogReadRefused = () =>
  new DataError({
    code: "E-DATA-READ-ONLY",
    message: "Polaris only shows known schema facts from database catalogs to agents.",
    fix: "Select documented schema columns directly from a supported catalog, or use describe.",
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

function namedSources(query: Query): NamedSource[] {
  return [
    ...query.ctes.flatMap(({ query }) => namedSources(query)),
    ...query.arms.flatMap(({ sources }) =>
      sources.flatMap((source) => ("query" in source ? namedSources(source.query) : [source]))
    ),
  ];
}

function watchedTokens(tokens: Tokens, watches: CatalogPolicy["watches"]) {
  return tokens.filter((_, i) => watches(tokens, i));
}

/** Project catalog sources before predicates, joins, and result clipping can read them. */
export function projectCatalog(sql: string, mode: ReadMode, policy: CatalogPolicy) {
  const tokens = readTokens(sql, mode);

  if (tokens === undefined) throw catalogReadRefused();
  const watched = watchedTokens(tokens, policy.watches);

  if (watched.length === 0 && policy.force !== true) return sql;

  if (policy.nested !== true && flatSelectList(tokens, mode) === undefined)
    throw catalogReadRefused();

  const query = readProjection(tokens, mode.engine, false);

  if (query === undefined || tokens.some((token) => symbol(token, ";"))) throw catalogReadRefused();
  const sources = namedSources(query);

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
    tokens.filter(
      (token, i) =>
        token.clause !== "from" && projected.has(token.lower) && symbol(tokens[i + 1], ".")
    )
  );

  if (
    edits.length === 0 ||
    watched.some(
      (token) =>
        !qualifiers.has(token) &&
        !edits.some((edit) => token.start >= edit.start && token.start < edit.end)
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

export function schemaFacts(
  schema: string,
  table: string,
  columns: ReadonlyArray<string> | undefined,
  quote: CatalogPolicy["quote"]
) {
  if (columns === undefined) throw catalogReadRefused();

  return `SELECT ${columns.map(quote).join(", ")} FROM ${quote(schema)}.${quote(table)}`;
}

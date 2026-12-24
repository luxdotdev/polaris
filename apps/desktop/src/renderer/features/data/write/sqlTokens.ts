/**
 * SQL split into coloured runs for a card's read-only statement: keywords, strings, numbers,
 * comments and punctuation, by `sqlSpans`, so what the server runs never looks like a comment or
 * a string (V-562).
 */
import type { DataEngine } from "@polaris/protocol";
import { sqlSpans } from "../sql/spans.ts";
import type { HiddenRange } from "./model.ts";

export type SqlTokenKind = "keyword" | "string" | "number" | "comment" | "punctuation" | "plain";

export interface SqlToken {
  readonly kind: SqlTokenKind;
  readonly text: string;
}

export interface MarkedToken extends SqlToken {
  readonly hidden: boolean;
}

const KEYWORDS = new Set(
  (
    "select from where update set insert into values delete returning join left right inner outer " +
    "full cross on using and or not null is in as with group by order having limit offset distinct " +
    "case when then else end create alter drop table index add column constraint primary key " +
    "foreign references default unique truncate replace merge upsert conflict do nothing exists " +
    "between like ilike true false asc desc union all interval cascade check collate if " +
    "autoincrement generated always stored virtual without rowid strict restrict action no " +
    "deferrable initially deferred immediate include concurrently match"
  ).split(" ")
);

const WORD = /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*|\d+(?:\.\d+)?|\s+|[^\w\s]/g;

const kindOf = (word: string): SqlTokenKind => {
  if (/^\d/.test(word)) return "number";

  if (/^\s/.test(word)) return "plain";

  if (/^\W/.test(word)) return "punctuation";

  return KEYWORDS.has(word.toLowerCase()) ? "keyword" : "plain";
};

/** The statement as runs that join back to it exactly; `engine` null while it isn't known. */
export const sqlTokens = (sql: string, engine: DataEngine | null): ReadonlyArray<SqlToken> => {
  const tokens: Array<SqlToken> = [];

  const push = (kind: SqlTokenKind, text: string) => {
    const last = tokens.at(-1);

    if (last?.kind === kind) tokens[tokens.length - 1] = { kind, text: last.text + text };
    else tokens.push({ kind, text });
  };

  for (const { kind, start, end } of sqlSpans(sql, engine)) {
    const text = sql.slice(start, end);

    if (kind === "code") for (const [word] of text.matchAll(WORD)) push(kindOf(word), word);
    else push(kind === "name" ? "plain" : kind, text);
  }

  return tokens;
};

/** The first `length` characters of the runs. */
export const cutTokens = (
  tokens: ReadonlyArray<SqlToken>,
  length: number
): ReadonlyArray<SqlToken> => {
  let left = length;

  return tokens.flatMap(({ kind, text }) => {
    const kept = text.slice(0, Math.max(0, left));

    left -= text.length;

    return kept === "" ? [] : [{ kind, text: kept }];
  });
};

/** The tokens split at the ranges, in order: each range is one hidden token, whatever it stands in for. */
export const markHidden = (
  tokens: ReadonlyArray<SqlToken>,
  ranges: ReadonlyArray<HiddenRange>
): ReadonlyArray<MarkedToken> => {
  const marked: Array<MarkedToken> = [];
  let start = 0;

  for (const { kind, text } of tokens) {
    const end = start + text.length;
    let from = start;

    for (const range of ranges) {
      if (range.end <= from || range.start >= end) continue;

      if (range.start > from)
        marked.push({ kind, text: text.slice(from - start, range.start - start), hidden: false });

      if (range.start >= start) marked.push({ kind, text: "", hidden: true });
      from = Math.min(end, range.end);
    }

    if (from < end) marked.push({ kind, text: text.slice(from - start), hidden: false });
    start = end;
  }

  return marked;
};

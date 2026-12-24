import { describe, expect, test } from "bun:test";
import type { DataEngine } from "@polaris/protocol";
import { maskLiterals, type SpanKind, sqlSpans } from "./spans.ts";
import { misread, MODES } from "./spans.testing.ts";

/** The text of each run of `kind`, in order. */
const runs = (sql: string, engine: DataEngine | null, kind: SpanKind) =>
  sqlSpans(sql, engine)
    .filter((span) => span.kind === kind)
    .map(({ start, end }) => sql.slice(start, end));

const quiet = (sql: string, engine: DataEngine | null) => [
  ...runs(sql, engine, "comment"),
  ...runs(sql, engine, "string"),
];

describe("code the server runs never reads as a comment or a string (V-562)", () => {
  // The record's three statements, each of which deleted every row.
  test.each([
    ["mysql", "DELETE FROM t WHERE id = 5--1 OR true", []],
    ["postgres", "DELETE FROM t WHERE note = 'a\\' OR true --'", ["--'", "'a\\'"]],
    ["mysql", "DELETE FROM t WHERE id = 1 # it's the test row\n OR true", ["# it's the test row"]],
  ] as const)("%s: %s", (engine, sql, parts) => {
    expect(quiet(sql, engine)).toEqual([...parts]);
    expect(misread(sql, engine, MODES[engine])).toEqual([]);
  });

  test.each<[DataEngine | null, string, ReadonlyArray<string>, ReadonlyArray<string>]>([
    ["mysql", "a -- b\nc", ["-- b"], []],
    ["mysql", "a --\tb\nc --", ["--\tb", "--"], []],
    ["postgres", "a--b\rc", ["--b"], []],
    ["sqlite", "a--b\rc\nd", ["--b\rc"], []],
    ["postgres", "a # b", [], []],
    ["postgres", "/* a /* b */ c */ d", ["/* a /* b */ c */"], []],
    ["mysql", "/* a /* b */ c */ d", ["/* a /* b */"], []],
    ["sqlite", "/* a /* b */ c */ d", ["/* a /* b */"], []],
    // Executable comments run, and a hint changes how the statement does.
    ["mysql", "delete from t /*!50000 where */ /*M! 'a' */ x", [], []],
    ["mysql", "delete /*+ NO_INDEX(t) */ from t", [], []],
    ["postgres", "/*+ SeqScan(t) */ delete from t", [], []],
    ["mysql", "/*!99999 ' */ OR true -- '", [], []],
    ["postgres", "'it''s' , x", [], ["'it''s'"]],
    ["postgres", "E'a\\' b' , x", [], ["'a\\' b'"]],
    ["postgres", "E'a' -- c\n'b\\' d' , 'e\\' f", ["-- c"], ["'a'", "'b\\' d'", "'e\\'"]],
    ["postgres", "type'a\\' b", [], ["'a\\'"]],
    ["postgres", "$$a$$ , $q$b$$c$q$ , d$$e", [], ["$$a$$", "$q$b$$c$q$"]],
    ["mysql", "$$a$$", [], []],
    ["mysql", "'a''b' , x", [], ["'a''b'"]],
    // sql_mode decides these, so what follows the doubt isn't claimed to be a string.
    ["mysql", "'a\\' OR true -- '", [], ["'a\\'"]],
    ["mysql", '"a" , "b\\" OR true -- "', [], []],
    ["sqlite", "'a\\' OR true", [], ["'a\\'"]],
    ["sqlite", "[a'b] , `c'd` , \"e'f\" , 'g'", [], ["'g'"]],
    ["sqlite", "$a('x) OR true --')", ["--')"], []],
    // An unknown engine: only what all three agree on.
    [null, "a -- b\n'it''s' /* c */", ["-- b", "/* c */"], ["'it''s'"]],
    [null, "5--1 OR true # b", ["# b"], []],
  ])("%p: %s", (engine, sql, comments, strings) => {
    expect(runs(sql, engine, "comment")).toEqual([...comments]);
    expect(runs(sql, engine, "string")).toEqual([...strings]);
  });
});

describe("SQL with its literals and comments blanked", () => {
  /** The SQL with each of `parts` replaced by as many spaces. */
  const blank = (sql: string, ...parts: ReadonlyArray<string>) =>
    parts.reduce((text, part) => text.replace(part, " ".repeat(part.length)), sql);

  test.each([
    ["select 'set' from t", ["'set'"]],
    ["select 'it''s' , x", ["'it''s'"]],
    ["select 1 -- delete\nfrom t", ["-- delete"]],
    ["select /* drop */ 1", ["/* drop */"]],
    ["select $$update$$, $q$x$q$", ["$$update$$", "$q$x$q$"]],
    ['select "it\'s" from t', []],
  ] as const)("%p", (sql, parts) => {
    expect(maskLiterals(sql, "postgres")).toBe(blank(sql, ...parts));
  });
});

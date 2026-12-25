import { expect } from "bun:test";
import type { DataEngine } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { sqlTokens } from "../write/sqlTokens.ts";
import { maskLiterals } from "./spans.ts";
import { misread, MODES } from "./spans.testing.ts";

const ENGINES = ["postgres", "mysql", "sqlite"] as const;

const PIECE = gen.constantFrom(
  ..."' \" ` [ ] \\ -- # /* */ /*! /*+ $$ $q$ E e $ $a( ) ( 1 5 a é ; . , - * /".split(" "),
  " ",
  "\n",
  "\r",
  "\t",
  "\u00a0",
  "''",
  "\\'",
  " OR true ",
  "'a'",
  "'a\\'"
);

const statement = gen.stringOf(PIECE, { minLength: 0, maxLength: 14 });

propTest("the coloured runs join back to the statement, whatever it holds", () =>
  property(statement, gen.constantFrom(...ENGINES, null), (sql, engine) => {
    expect(
      sqlTokens(sql, engine)
        .map((token) => token.text)
        .join("")
    ).toBe(sql);
    expect(maskLiterals(sql, engine)).toHaveLength(sql.length);
  })
);

/**
 * Where the Daemon's reader and the server part ways, and this one follows the server: SQLite's
 * `$a('b)` is one variable, quote and all, and an E'' straight after a dollar quote, a syntax
 * error, still escapes.
 */
const daemonDiffers = (sql: string, engine: DataEngine) =>
  (engine === "sqlite" && /[$@#:]\S*\(/.test(sql)) || (engine === "postgres" && /\$E'/i.test(sql));

propTest("no code by the Daemon's reading is coloured as a comment or string, on any engine", () =>
  property(statement, gen.constantFrom(...ENGINES), (sql, engine) => {
    if (daemonDiffers(sql, engine)) return;
    expect(misread(sql, engine, MODES[engine])).toEqual([]);
    expect(misread(sql, null, MODES[engine])).toEqual([]);
  })
);

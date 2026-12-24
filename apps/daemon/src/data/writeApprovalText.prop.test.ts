/** V-556: an approval's SQL, with its hidden literals put back, is exactly the statement that runs. */
import { expect } from "bun:test";
import { Redacted } from "effect";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { approvalText, HIDDEN_LITERAL } from "./writeApprovalText.ts";
import type { ReadMode } from "./readTokens.ts";

const SECRET = "tok-7Hq2xLm";

const KNOWN = [Redacted.make(SECRET)];

interface Piece {
  readonly sql: string;
  readonly kind: "code" | "literal" | "secret";
}

const pieces =
  (kind: Piece["kind"]) =>
  (...texts: ReadonlyArray<string>): ReadonlyArray<Piece> =>
    texts.map((sql) => ({ sql, kind }));

const code = pieces("code");

const literal = pieces("literal");

const secret = pieces("secret");

const SHARED: ReadonlyArray<Piece> = [
  ...code("token", "OR", "AND", "true", "password", "=", "(", ")", ",", "<>", "||", "api_key.x"),
  ...code("/**/", "/* it's token=x */", '/* " */', "-- token=y ' \n&", ":", "&"),
  ...literal("'plain'", "'it''s'", "''", "'token OR true'", "'-- no'", "'/* no */'"),
  ...literal("'[redacted]'", "7", "4.25", ".5", "1e5", "2.5E-3"),
  ...secret(`'${SECRET}'`, `'a ''${SECRET}'' b'`, `'token=${SECRET}'`),
];

const ENGINES: ReadonlyArray<{
  readonly name: string;
  readonly mode: ReadMode;
  readonly pieces: ReadonlyArray<Piece>;
}> = [
  {
    name: "postgres",
    mode: { engine: "postgres", standardConformingStrings: true },
    pieces: [
      ...SHARED,
      ...code("$1", "$12", "::text", "/* a /* nested ' */ b */", "users.token", '"pass word"'),
      ...literal("$$it's$$", "$tag$ $$ ' $tag$", "'back\\'", "0x1F"),
      ...secret(`$t$${SECRET}$t$`),
    ],
  },
  {
    name: "mysql",
    mode: { engine: "mysql", sqlMode: "" },
    pieces: [
      ...SHARED,
      ...code("?", "`tok``en`", "# token='x\n", "@v", "0X1F", "--x"),
      ...literal("'it\\'s'", '"double ""q"""', "0x1f", "0b101"),
      ...secret(`"${SECRET}"`, `0x${Buffer.from(SECRET).toString("hex")}`),
    ],
  },
  {
    name: "mysql with ANSI_QUOTES and NO_BACKSLASH_ESCAPES",
    mode: { engine: "mysql", sqlMode: "ANSI_QUOTES,NO_BACKSLASH_ESCAPES" },
    pieces: [...SHARED, ...code("?", "`tok``en`", '"an ident"'), ...literal("'back\\'")],
  },
  {
    name: "sqlite",
    mode: { engine: "sqlite" },
    pieces: [
      ...SHARED,
      ...code("?1", ":name", "[pass word]", "`x`", '"pass word"'),
      ...literal("0x1F"),
    ],
  },
];

/** PostgreSQL joins literals over a line break into one, so none here holds only blanks and one. */
const GAPS = [" ", "  ", " /**/ ", "\t"];

/** The shown text with each stand-in replaced by the literal it hides. */
const putBack = (shown: ReturnType<typeof approvalText>, hidden: ReadonlyArray<string>) => {
  let from = 0;
  let sql = "";

  for (const [i, { start, end }] of shown.hidden.entries()) {
    sql += shown.text.slice(from, start) + (hidden[i] ?? "");
    from = end;
  }

  return sql + shown.text.slice(from);
};

for (const engine of ENGINES)
  propTest(
    `${engine.name}: only whole literals are hidden, and putting them back gives the statement`,
    property(
      gen.array(
        gen.record({ piece: gen.constantFrom(...engine.pieces), gap: gen.constantFrom(...GAPS) }),
        { minLength: 1, maxLength: 14 }
      ),
      gen.bool(),
      (parts, credentialTable) => {
        const hides = ({ kind }: Piece) =>
          kind === "secret" || (kind === "literal" && credentialTable);

        const sql = parts.map(({ piece, gap }) => piece.sql + gap).join("");

        const shown = approvalText(sql, engine.mode, {
          known: KNOWN,
          credentials: credentialTable ? undefined : [],
        });

        const literals = parts.flatMap(({ piece }) => (hides(piece) ? [piece.sql] : []));

        expect(putBack(shown, literals)).toBe(sql);
        expect(shown.text).toBe(
          parts.map(({ piece, gap }) => (hides(piece) ? HIDDEN_LITERAL : piece.sql) + gap).join("")
        );
      }
    )
  );

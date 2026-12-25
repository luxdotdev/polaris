/** Whether a statement that projects a catalog could also run code that reads one whole (ADR 0091). */
import type { SQL } from "bun";
import { catalogReadRefused } from "./catalogRead.ts";
import { isIdentifier } from "./readShape.ts";
import { readTokens, type ReadMode, type ReadToken } from "./readTokens.ts";

export const mixedRead = () =>
  catalogReadRefused(
    "Polaris can't tell which catalog columns this statement's function, operator, cast, domain, view or row policy reads.",
    "Read the catalog in one statement, and the rest in another."
  );

/** Refused before the statement runs: its own call could read the catalog it also projects. */
export function refuseMixedCall(projected: ReadonlyArray<string>, written: boolean) {
  if (projected.length > 0 && written) throw mixedRead();
}

type Tokens = ReadonlyArray<ReadToken>;

const spell = (tokens: Tokens) =>
  tokens.filter(isIdentifier).flatMap(({ text, lower }) => {
    const written = text ?? lower;

    return [written, lower, written.replace(/[A-Z]/g, (letter) => letter.toLowerCase())];
  });

/** A name as written, and as PostgreSQL folds it: a word's ASCII letters only. */
export const spellings = (sql: string, mode: ReadMode) => [
  ...new Set(spell(readTokens(sql, mode) ?? [])),
];

/** The catalog's names for the types SQL has its own words for. */
const TYPE_WORDS = new Map(
  Object.entries({
    int: ["int4"],
    integer: ["int4"],
    smallint: ["int2"],
    bigint: ["int8"],
    real: ["float4"],
    float: ["float4", "float8"],
    double: ["float8"],
    dec: ["numeric"],
    decimal: ["numeric"],
    boolean: ["bool"],
    char: ["bpchar", "varchar"],
    character: ["bpchar", "varchar"],
    nchar: ["bpchar", "varchar"],
    national: ["bpchar", "varchar"],
    bit: ["varbit"],
    time: ["timetz"],
    timestamp: ["timestamptz"],
  })
);

const isText = (token: ReadToken | undefined, ...texts: string[]) =>
  token !== undefined && token.kind !== "literal" && texts.includes(token.lower);

const BEFORE_RELATION = ["from", "join", "only", ",", "("];

/** Names that could be a type's: not a relation in a FROM list, nor the front of a dotted name. */
function typeNames(tokens: Tokens) {
  const names = spell(
    tokens.filter((token, i) => {
      if (isText(tokens[i + 1], ".")) return false;

      // `FROM dom(1)` casts.
      if (isText(tokens[i + 1], "(")) return true;
      let first = i;

      while (isText(tokens[first - 1], ".")) first -= 2;

      // A column definition list, `AS (id dom)`, counts as the FROM clause too.
      return token.clause !== "from" || !isText(tokens[first - 1], ...BEFORE_RELATION);
    })
  );

  return [...new Set(names.flatMap((name) => [name, ...(TYPE_WORDS.get(name) ?? [])]))];
}

/** Operators that SQL's own words stand for. */
const OPERATOR_WORDS = new Map(
  Object.entries({
    in: ["="],
    using: ["="],
    natural: ["="],
    case: ["="],
    distinct: ["="],
    nullif: ["="],
    not: ["<>"],
    between: [">=", "<=", "<", ">"],
    like: ["~~", "!~~"],
    ilike: ["~~*", "!~~*"],
    similar: ["~", "!~"],
  })
);

/** A run of operator characters as PostgreSQL splits it: `=-` is `=` and `-`, `@-` is one. */
function splitOperators(run: string): string[] {
  if (run === "") return [];
  const own = /[~!@#%^&|`?]/.test(run) ? run : run.replace(/(?<=.)[+-]+$/, "");

  return [own === "!=" ? "<>" : own, ...splitOperators(run.slice(own.length))];
}

const SELECTS_ALL = ["select", "distinct", "all", ",", "(", "."];

function operators(tokens: Tokens) {
  const named = tokens.some((token) => isText(token, "operator"));
  const found = new Set<string>();
  let run = "";

  for (const [i, token] of tokens.entries()) {
    for (const operator of OPERATOR_WORDS.get(token.lower) ?? []) found.add(operator);

    if (token.kind !== "symbol" || !/^[-+*/<>=~!@#%^&|`?]$/.test(token.lower)) continue;
    const next = tokens[i + 1];
    const star = token.lower === "*" && run === "" && isText(tokens[i - 1], ...SELECTS_ALL);

    if (star && !named) continue;
    run += token.lower;

    if (next?.start === token.end && /^[-+*/<>=~!@#%^&|`?]$/.test(next.lower)) continue;

    for (const operator of splitOperators(run)) found.add(operator);
    run = "";
  }

  return [...found];
}

/** Extensions whose functions only compute; any other extension's functions are refused. */
export const PURE_EXTENSIONS = [
  "pgcrypto",
  "uuid-ossp",
  "citext",
  "hstore",
  "ltree",
  "pg_trgm",
  "unaccent",
  "fuzzystrmatch",
  "intarray",
  "cube",
  "earthdistance",
  "isn",
  "seg",
  "btree_gin",
  "btree_gist",
  "postgis",
  "vector",
];

/** Objects from here on were created after the server was set up. */
export const FIRST_USER_OID = 16_384;

/** An SQL condition: function `p` in language `l` runs code Polaris hasn't reviewed. */
export const unreviewedCode = (tx: SQL) =>
  tx`(p.oid >= ${FIRST_USER_OID}::pg_catalog.int8 AND (l.lanname NOT IN ('internal', 'c')
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid
      WHERE d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND d.objid = p.oid AND d.deptype = 'e'
        AND e.extname <> ALL(${PURE_EXTENSIONS}::pg_catalog.text[]))))`;

interface MixedStatement {
  readonly sql: string;
  /** The statement as it runs, whose projections compare values too. */
  readonly projected: string;
  readonly mode: ReadMode;
  /** The relations it locked. */
  readonly held: ReadonlyArray<string>;
  /** Built-ins known not to run SQL text or show a catalog. */
  readonly reviewed: ReadonlyArray<string>;
  /** Count only these functions, not every written one, and none of the rules an owner skips. */
  readonly only?: {
    readonly functions: ReadonlyArray<string>;
    /** Those the statement calls itself. */
    readonly called: ReadonlyArray<string>;
    /** Whether a view that reads a catalog, or calls an unreviewed built-in, counts too. */
    readonly rules: boolean;
  };
}

/**
 * An SQL condition: a SQL or procedural function behind an operator, a cast, a domain, or a view or
 * row policy among the relations `held`, could run in this statement. An unrelated one doesn't count;
 * the undecided cases do (ADR 0091). So does a function of an unreviewed extension, or a built-in the
 * agent couldn't call itself.
 */
export function mixedCode(tx: SQL, { sql, projected, mode, held, reviewed, only }: MixedStatement) {
  const tokens = readTokens(sql, mode) ?? [];
  const names = [...new Set(spell(tokens))];
  const types = typeNames(tokens);
  const symbols = operators(readTokens(projected, mode) ?? []);

  return tx`EXISTS (
    WITH RECURSIVE bodies AS MATERIALIZED (
      SELECT p.oid FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang
      WHERE ${unreviewedCode(tx)}
        AND (${only === undefined} OR p.oid::pg_catalog.text = ANY(${[...(only?.functions ?? [])]}::pg_catalog.text[]))
    ), generic AS MATERIALIZED (
      -- A function of any type can turn a literal into the checked type it was given beside it.
      SELECT ${symbols.some((symbol) => symbol === "||" || symbol === "#=")} OR EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.unnest(p.proargtypes) AS taken(typ)
        JOIN pg_catalog.pg_type t ON t.oid = taken.typ
        WHERE p.proname = ANY(${names}::pg_catalog.text[]::pg_catalog.name[])
          AND t.typtype = 'p' AND t.typname LIKE 'any_%') AS used
    ), rules AS MATERIALIZED (
      SELECT 'pg_catalog.pg_rewrite'::pg_catalog.regclass AS kind, w.oid, w.ev_action::pg_catalog.text AS tree
      FROM pg_catalog.pg_rewrite w JOIN pg_catalog.pg_class c ON c.oid = w.ev_class
      WHERE c.relkind = 'v' AND c.oid >= ${FIRST_USER_OID}::pg_catalog.int8
        AND c.oid::pg_catalog.text = ANY(${[...held]}::pg_catalog.text[])
      UNION ALL
      SELECT 'pg_catalog.pg_policy'::pg_catalog.regclass, w.oid, w.polqual::pg_catalog.text
      FROM pg_catalog.pg_policy w JOIN pg_catalog.pg_class c ON c.oid = w.polrelid
      WHERE c.relrowsecurity AND c.oid::pg_catalog.text = ANY(${[...held]}::pg_catalog.text[])
        AND (${only === undefined} OR pg_catalog.row_security_active(c.oid) OR EXISTS (
          SELECT 1 FROM pg_catalog.pg_class v WHERE v.relkind = 'v'
            AND v.oid >= ${FIRST_USER_OID}::pg_catalog.int8
            AND v.oid::pg_catalog.text = ANY(${[...held]}::pg_catalog.text[])))
    ), steps(aggregate, step) AS MATERIALIZED (
      SELECT a.aggfnoid::pg_catalog.oid, step.id::pg_catalog.oid FROM pg_catalog.pg_aggregate a
      CROSS JOIN LATERAL pg_catalog.unnest(ARRAY[a.aggtransfn, a.aggfinalfn, a.aggcombinefn, a.aggserialfn,
        a.aggdeserialfn, a.aggmtransfn, a.aggminvtransfn, a.aggmfinalfn]) AS step(id)
      WHERE a.aggfnoid::pg_catalog.oid >= ${FIRST_USER_OID}::pg_catalog.int8
    ), used(oid) AS MATERIALIZED (
      SELECT calls.parts[1]::pg_catalog.oid FROM rules w CROSS JOIN LATERAL pg_catalog.regexp_matches(
        w.tree, ':(?:funcid|aggfnoid|winfnoid) ([0-9]+)[[:space:]]', 'g') AS calls(parts)
      UNION SELECT o.oprcode FROM pg_catalog.pg_operator o WHERE o.oid >= ${FIRST_USER_OID}::pg_catalog.int8
      UNION SELECT c.castfunc FROM pg_catalog.pg_cast c WHERE c.oid >= ${FIRST_USER_OID}::pg_catalog.int8
      UNION SELECT s.step FROM steps s
    ), unsafe AS MATERIALIZED (
      SELECT oid FROM bodies UNION ALL
      SELECT p.oid FROM used JOIN pg_catalog.pg_proc p ON p.oid = used.oid
      WHERE p.oid < ${FIRST_USER_OID}::pg_catalog.int8 AND (p.provolatile <> 'i' OR p.proretset)
        AND p.proname <> ALL(${[...reviewed]}::pg_catalog.text[]) AND ${only?.rules !== false}
    ), written AS MATERIALIZED (
      SELECT oid FROM unsafe UNION ALL
      SELECT s.aggregate FROM steps s WHERE s.step IN (SELECT oid FROM unsafe)
    ), casts AS MATERIALIZED (
      SELECT c.castsource, c.casttarget, c.castcontext FROM pg_catalog.pg_cast c
      WHERE c.oid >= ${FIRST_USER_OID}::pg_catalog.int8 AND c.castfunc IN (SELECT oid FROM written)
    ), operators AS MATERIALIZED (
      SELECT o.oprname, o.oprleft, o.oprright FROM pg_catalog.pg_operator o
      WHERE o.oid >= ${FIRST_USER_OID}::pg_catalog.int8 AND o.oprname = ANY(${symbols}::pg_catalog.text[])
        AND o.oprcode IN (SELECT oid FROM written)
    ), checked AS MATERIALIZED (
      SELECT DISTINCT k.contypid AS typ FROM pg_catalog.pg_constraint k
      JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_constraint'::pg_catalog.regclass AND d.objid = k.oid
      WHERE k.contypid <> 0 AND (
        (d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND d.refobjid IN (SELECT oid FROM written))
        OR (d.refclassid = 'pg_catalog.pg_operator'::pg_catalog.regclass AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_operator o WHERE o.oid = d.refobjid AND o.oid >= ${FIRST_USER_OID}::pg_catalog.int8
            AND o.oprcode IN (SELECT oid FROM written))))
    ), ends AS MATERIALIZED (
      SELECT t.oid AS typ, t.typname AS name, e.oid AS root, e.typname AS element,
        e.oid < ${FIRST_USER_OID}::pg_catalog.int8 AS builtin
      FROM pg_catalog.pg_type t
      JOIN pg_catalog.pg_type e ON e.oid = CASE WHEN t.typcategory = 'A' THEN t.typelem ELSE t.oid END
      WHERE t.oid IN (SELECT castsource FROM casts UNION SELECT casttarget FROM casts
        UNION SELECT oprleft FROM operators UNION SELECT oprright FROM operators)
    ), holds(root, typ) AS (
      SELECT root, root FROM ends WHERE NOT builtin UNION SELECT typ, typ FROM checked
      UNION
      SELECT h.root, coalesce(c.reltype, k.contypid, d.objid) FROM holds h
      JOIN pg_catalog.pg_depend d ON d.refclassid = 'pg_catalog.pg_type'::pg_catalog.regclass AND d.refobjid = h.typ
        AND d.classid IN ('pg_catalog.pg_type'::pg_catalog.regclass, 'pg_catalog.pg_class'::pg_catalog.regclass,
          'pg_catalog.pg_constraint'::pg_catalog.regclass)
      LEFT JOIN pg_catalog.pg_class c ON d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND c.oid = d.objid
      LEFT JOIN pg_catalog.pg_constraint k
        ON d.classid = 'pg_catalog.pg_constraint'::pg_catalog.regclass AND k.oid = d.objid
      WHERE coalesce(c.reltype, k.contypid, d.objid) <> 0
    ), roots AS MATERIALIZED (
      SELECT h.root, bool_or(t.typname = ANY(${types}::pg_catalog.text[]::pg_catalog.name[])) AS typed,
        bool_or(coalesce(p.proname = ANY(${names}::pg_catalog.text[]::pg_catalog.name[]), false)) AS called,
        bool_or(t.typname = ANY(${names}::pg_catalog.text[]::pg_catalog.name[])
          OR coalesce(p.proname = ANY(${names}::pg_catalog.text[]::pg_catalog.name[]), false)
          OR coalesce(o.oprresult = h.typ AND o.oprname = ANY(${symbols}::pg_catalog.text[]), false)) AS present
      FROM holds h JOIN pg_catalog.pg_type t ON t.oid = h.typ
      LEFT JOIN pg_catalog.pg_depend d ON d.refclassid = 'pg_catalog.pg_type'::pg_catalog.regclass AND d.refobjid = h.typ
      LEFT JOIN pg_catalog.pg_proc p ON d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND p.oid = d.objid
      LEFT JOIN pg_catalog.pg_operator o ON d.classid = 'pg_catalog.pg_operator'::pg_catalog.regclass AND o.oid = d.objid
      GROUP BY h.root
    ), known AS MATERIALIZED (
      SELECT o.oprname, o.oprleft, o.oprright FROM pg_catalog.pg_operator o
      WHERE o.oid < ${FIRST_USER_OID}::pg_catalog.int8 AND o.oprname = ANY(${symbols}::pg_catalog.text[])
    )
    SELECT 1 FROM written
    WHERE oid::pg_catalog.text = ANY(${[...(only?.called ?? [])]}::pg_catalog.text[])
    UNION ALL
    SELECT 1 FROM rules w WHERE (${only?.rules !== false} AND EXISTS (
        SELECT 1 FROM pg_catalog.regexp_matches(w.tree, ':relid ([0-9]+)[[:space:]]', 'g') AS reads(parts)
        WHERE reads.parts[1]::pg_catalog.int8 BETWEEN 1 AND ${FIRST_USER_OID - 1}::pg_catalog.int8))
      OR EXISTS (SELECT 1 FROM pg_catalog.regexp_matches(w.tree, ':(?:funcid|aggfnoid|winfnoid) ([0-9]+)[[:space:]]', 'g') AS calls(parts)
        WHERE calls.parts[1]::pg_catalog.oid IN (SELECT oid FROM written))
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
        LEFT JOIN pg_catalog.pg_operator o
          ON d.refclassid = 'pg_catalog.pg_operator'::pg_catalog.regclass AND o.oid = d.refobjid
        WHERE d.classid = w.kind AND d.objid = w.oid
          AND ((o.oid >= ${FIRST_USER_OID}::pg_catalog.int8 AND o.oprcode IN (SELECT oid FROM written))
          OR (d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND d.refobjid IN (SELECT oid FROM written))
          OR (d.refclassid = 'pg_catalog.pg_type'::pg_catalog.regclass
            AND d.refobjid IN (SELECT h.typ FROM holds h JOIN checked ON checked.typ = h.root))))
    UNION ALL
    SELECT 1 FROM checked JOIN roots r ON r.root = checked.typ CROSS JOIN generic WHERE r.typed OR r.called OR (r.present AND generic.used)
    UNION ALL
    SELECT 1 FROM casts c JOIN ends s ON s.typ = c.castsource JOIN ends t ON t.typ = c.casttarget
    LEFT JOIN roots sr ON sr.root = s.root LEFT JOIN roots tr ON tr.root = t.root
    WHERE (s.builtin OR sr.present) AND (
      (c.castcontext = 'i' AND (t.builtin OR tr.present OR EXISTS (
        SELECT 1 FROM pg_catalog.pg_operator o JOIN holds h ON h.root = t.root AND h.typ IN (o.oprleft, o.oprright)
        WHERE o.oprname = ANY(${symbols}::pg_catalog.text[]) AND NOT EXISTS (SELECT 1 FROM known k
          WHERE k.oprname = o.oprname AND k.oprleft = s.typ AND k.oprright = s.typ))))
      OR tr.typed
      OR (t.builtin AND (t.name = ANY(${types}::pg_catalog.text[]::pg_catalog.name[])
        OR t.element = ANY(${types}::pg_catalog.text[]::pg_catalog.name[])
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_type held WHERE held.oid >= ${FIRST_USER_OID}::pg_catalog.int8
          AND held.typname = ANY(${types}::pg_catalog.text[]::pg_catalog.name[])
          AND (held.typrelid <> 0 OR held.typbasetype <> 0 OR held.typelem <> 0)))))
    UNION ALL
    SELECT 1 FROM operators o LEFT JOIN ends l ON l.typ = o.oprleft LEFT JOIN ends r ON r.typ = o.oprright
    LEFT JOIN roots lr ON lr.root = l.root LEFT JOIN roots rr ON rr.root = r.root
    WHERE NOT EXISTS (SELECT 1 FROM known k WHERE k.oprname = o.oprname)
      OR (coalesce(l.builtin, true) AND coalesce(r.builtin, true))
      OR lr.present OR rr.present
      OR (l.builtin <> r.builtin AND NOT EXISTS (SELECT 1 FROM known k WHERE k.oprname = o.oprname
        AND k.oprleft = CASE WHEN l.builtin THEN l.typ ELSE r.typ END AND k.oprright = k.oprleft))
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_cast c WHERE c.castcontext = 'i'
        AND c.casttarget IN (o.oprleft, o.oprright) AND c.casttarget >= ${FIRST_USER_OID}::pg_catalog.int8
        AND NOT EXISTS (SELECT 1 FROM known k WHERE k.oprname = o.oprname
          AND k.oprleft = c.castsource AND k.oprright = c.castsource)))`;
}

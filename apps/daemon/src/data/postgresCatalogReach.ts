/** Which SQL and procedural functions a read could run, and whether they read a catalog (ADR 0091). */
import type { SQL } from "bun";
import { reviewedPostgresFunctions } from "./postgresCatalogFacts.ts";
import { FIRST_USER_OID, unreviewedCode } from "./postgresMixedRead.ts";
import { closing, isIdentifier, symbol, word } from "./readShape.ts";
import { readTokens, type ReadMode, type ReadToken } from "./readTokens.ts";

/** Function oids: those whose text reads a catalog, and all that may, dynamic SQL and other languages too. */
export interface CatalogReaders {
  readonly certain: ReadonlyArray<string>;
  readonly possible: ReadonlyArray<string>;
}

interface Routine {
  readonly id: string;
  readonly name: string;
  readonly language: string;
  /** Null for C code, which has no text to read. */
  readonly body: string | null;
  /** Its own search path names information_schema, whose views then need no schema. */
  readonly searches: boolean;
  /** An operator, cast or domain runs it, so any function's text may too without naming it. */
  readonly implied: boolean;
}

interface Relation {
  readonly schema: string;
  readonly name: string;
  readonly system: boolean;
  /** A view or row policy that reads a catalog. */
  readonly catalog: boolean;
  /** Its view or row policy calls a built-in that may show one. */
  readonly unreviewed: boolean;
  /** Whether its name alone finds it. */
  readonly visible: boolean;
  /** Functions of the user's that its view or row policy calls. */
  readonly functions: ReadonlyArray<string>;
}

interface Mention {
  readonly name: string;
  readonly schema: string | undefined;
  /** Where a relation or a call stands, not only a word that is spelled like one. */
  readonly read: boolean;
  readonly called: boolean;
}

/** How deep functions are followed; one past it may read a catalog. */
const DEPTH = 8;

type Tokens = ReadonlyArray<ReadToken>;

/** Whether the name at `i` is a relation's, not an alias, a column or a CTE of the same text. */
const readsRelation = (tokens: Tokens, i: number, ctes: ReadonlySet<string>) => {
  const before = tokens[symbol(tokens[i - 1], ".") ? i - 3 : i - 1];

  if (ctes.has(tokens[i]!.lower)) return false;

  return (
    word(before, "table") ||
    (tokens[i]!.clause === "from" &&
      (word(before, "from", "join", "only") || symbol(before, ",") || symbol(before, "(")))
  );
};

/** Where each window of `WINDOW w AS (…), v AS (…)` is named, which hides no relation. */
const windowNames = (tokens: Tokens) =>
  new Set(
    tokens.flatMap((token, i) => {
      const named: number[] = [];

      if (!word(token, "window")) return named;

      for (let at = i + 1; word(tokens[at + 1], "as") && symbol(tokens[at + 2], "(");) {
        named.push(at);
        const next = closing(tokens, at + 2) + 1;

        if (!symbol(tokens[next], ",")) break;
        at = next + 1;
      }

      return named;
    })
  );

const definedNames = (tokens: Tokens) => {
  const windows = windowNames(tokens);

  return new Set(
    tokens.flatMap((token, i) =>
      !windows.has(i) &&
      word(tokens[i + 1], "as") &&
      (symbol(tokens[i + 2], "(") || word(tokens[i + 2], "materialized", "not"))
        ? [token.lower]
        : []
    )
  );
};

/** The names in a function's text; undefined when it runs text of its own or can't be split. */
export function mentions(
  { language, body, searches }: Pick<Routine, "language" | "body" | "searches">,
  mode: ReadMode
): ReadonlyArray<Mention> | undefined {
  if (body === null || searches || !["sql", "plpgsql"].includes(language)) return undefined;
  const tokens = readTokens(body, mode);

  if (tokens === undefined || (language === "plpgsql" && tokens.some((t) => word(t, "execute"))))
    return undefined;

  const ctes = definedNames(tokens);

  return tokens.flatMap((token, i) => {
    if (!isIdentifier(token) || symbol(tokens[i + 1], ".")) return [];
    const called = symbol(tokens[i + 1], "(");

    return [
      {
        name: token.lower,
        schema: symbol(tokens[i - 1], ".") ? tokens[i - 2]?.lower : undefined,
        read: !called && readsRelation(tokens, i, ctes),
        called,
      },
    ];
  });
}

const steps = (tx: SQL) => tx`pg_catalog.unnest(ARRAY[a.aggtransfn, a.aggfinalfn, a.aggcombinefn,
  a.aggserialfn, a.aggdeserialfn, a.aggmtransfn, a.aggminvtransfn, a.aggmfinalfn]) AS step(id)`;

const routineColumns = (tx: SQL) => tx`
  p.oid::pg_catalog.text AS id, lower(p.proname) AS name, l.lanname AS language,
  CASE WHEN l.lanname IN ('internal', 'c') THEN NULL
    WHEN p.prosrc = '' THEN pg_catalog.pg_get_functiondef(p.oid) ELSE p.prosrc END AS body,
  coalesce(pg_catalog.array_to_string(p.proconfig, ' ') ~* 'search_path.*information_schema', false) AS searches`;

/** The written functions with these names. */
const routinesNamed = (tx: SQL, names: ReadonlyArray<string>) => tx<Routine[]>`
  SELECT ${routineColumns(tx)}, false AS implied
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang
  WHERE lower(p.proname) = ANY(${[...names]}::pg_catalog.text[]) AND ${unreviewedCode(tx)}`;

/** The steps of the aggregates with these names. */
const stepsNamed = (tx: SQL, names: ReadonlyArray<string>) => tx<
  Array<{ id: string; name: string }>
>`
  SELECT step.id::pg_catalog.oid::pg_catalog.text AS id, lower(p.proname) AS name
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_aggregate a ON a.aggfnoid = p.oid
  CROSS JOIN LATERAL ${steps(tx)}
  WHERE lower(p.proname) = ANY(${[...names]}::pg_catalog.text[])
    AND p.oid >= ${FIRST_USER_OID}::pg_catalog.int8`;

/** A built-in `p` that may run SQL text or show a catalog. */
const unreviewedBuiltin = (tx: SQL) => tx`(p.oid < ${FIRST_USER_OID}::pg_catalog.int8
  AND (p.provolatile <> 'i' OR p.proretset)
  AND p.proname <> ALL(${reviewedPostgresFunctions()}::pg_catalog.text[]))`;

/** The relations with these names; a view or row policy is followed to the catalogs behind it. */
const relationsNamed = (tx: SQL, names: ReadonlyArray<string>) => tx<Relation[]>`
  WITH RECURSIVE named AS MATERIALIZED (
    SELECT c.oid, n.nspname AS schema, lower(c.relname) AS name,
      (c.oid < ${FIRST_USER_OID}::pg_catalog.int8
        AND n.nspname IN ('pg_catalog', 'information_schema', 'pg_toast'))
      OR (c.relkind IN ('v', 'm') AND EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid
          AND d.deptype = 'e')) AS system,
      pg_catalog.pg_table_is_visible(c.oid) AS visible
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE lower(c.relname) = ANY(${[...names]}::pg_catalog.text[])
      AND c.relkind IN ('r', 'v', 'm', 'f', 'p')
  ), ${behind(tx, tx`SELECT oid, oid FROM named WHERE NOT system`)}
, calls(root, oid) AS MATERIALIZED (
    SELECT b.root, called.parts[1]::pg_catalog.oid FROM behind b JOIN rules w ON w.rel = b.oid
    CROSS JOIN LATERAL pg_catalog.regexp_matches(
      w.tree, ':(?:funcid|aggfnoid|winfnoid) ([0-9]+)[[:space:]]', 'g') AS called(parts)
  )
  SELECT n.schema, n.name, n.system, n.visible,
    EXISTS (SELECT 1 FROM behind b WHERE b.root = n.oid
      AND b.oid < ${FIRST_USER_OID}::pg_catalog.int8) AS catalog,
    EXISTS (SELECT 1 FROM calls JOIN pg_catalog.pg_proc p ON p.oid = calls.oid
      WHERE calls.root = n.oid AND ${unreviewedBuiltin(tx)}) AS unreviewed,
    ARRAY(SELECT calls.oid::pg_catalog.text FROM calls
      WHERE calls.root = n.oid AND calls.oid >= ${FIRST_USER_OID}::pg_catalog.int8
      UNION SELECT step.id::pg_catalog.oid::pg_catalog.text FROM calls
      JOIN pg_catalog.pg_aggregate a ON a.aggfnoid::pg_catalog.oid = calls.oid
      CROSS JOIN LATERAL ${steps(tx)}
      WHERE calls.root = n.oid AND calls.oid >= ${FIRST_USER_OID}::pg_catalog.int8) AS functions
  FROM named n`;

/** CTEs `rules` and `behind`: every relation behind each root's views and row policies. */
const behind = (tx: SQL, start: SQL.Query<unknown>) => tx`
  rules AS (
    SELECT w.ev_class AS rel, w.ev_action::pg_catalog.text AS tree FROM pg_catalog.pg_rewrite w
    WHERE w.ev_class >= ${FIRST_USER_OID}::pg_catalog.int8 AND w.rulename = '_RETURN'
    UNION ALL SELECT w.polrelid, w.polqual::pg_catalog.text FROM pg_catalog.pg_policy w
  ), behind(root, oid) AS (
    ${start}
    UNION
    SELECT b.root, reads.parts[1]::pg_catalog.oid FROM behind b JOIN rules w ON w.rel = b.oid
    CROSS JOIN LATERAL pg_catalog.regexp_matches(
      w.tree, ':relid ([0-9]+)[[:space:]]', 'g') AS reads(parts)
    WHERE reads.parts[1] <> '0'
  )`;

/** The user relations a statement's words could name, and those behind them: a guess before any lock. */
export const relationsSpelled = async (tx: SQL, names: ReadonlyArray<string>) => {
  const rows = await tx<Array<{ id: string }>>`
    WITH RECURSIVE ${behind(
      tx,
      tx`SELECT c.oid, c.oid FROM pg_catalog.pg_class c
        WHERE c.relname = ANY(${[...names]}::pg_catalog.text[]::pg_catalog.name[])
          AND c.oid >= ${FIRST_USER_OID}::pg_catalog.int8`
    )}
    SELECT DISTINCT oid::pg_catalog.text AS id FROM behind`;

  return rows.map(({ id }) => id);
};

/** Built-ins that may run SQL text or show a catalog, by name. */
const unreviewedBuiltins = (tx: SQL, names: ReadonlyArray<string>) => tx<Array<{ name: string }>>`
  SELECT DISTINCT p.proname AS name FROM pg_catalog.pg_proc p
  WHERE p.proname = ANY(${[...names]}::pg_catalog.text[]::pg_catalog.name[])
    AND ${unreviewedBuiltin(tx)}`;

/** The functions a statement could start: those it calls, or its relations, operators, casts and domains do. */
const roots = (tx: SQL, called: ReadonlyArray<string>, held: ReadonlyArray<string>) => tx<
  Routine[]
>`
  WITH implied(oid) AS (
    SELECT o.oprcode FROM pg_catalog.pg_operator o WHERE o.oid >= ${FIRST_USER_OID}::pg_catalog.int8
    UNION SELECT c.castfunc FROM pg_catalog.pg_cast c WHERE c.oid >= ${FIRST_USER_OID}::pg_catalog.int8
    UNION SELECT d.refobjid FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_depend d
      ON d.classid = 'pg_catalog.pg_constraint'::pg_catalog.regclass AND d.objid = k.oid
        AND d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass
      WHERE k.contypid <> 0
  ), started(oid) AS (
    SELECT oid FROM implied
    UNION SELECT p.oid FROM pg_catalog.pg_proc p WHERE p.oid::pg_catalog.text = ANY(${[...called]}::pg_catalog.text[])
    UNION SELECT calls.parts[1]::pg_catalog.oid FROM (
        SELECT w.ev_class AS rel, w.ev_action::pg_catalog.text AS tree FROM pg_catalog.pg_rewrite w
        WHERE w.rulename = '_RETURN'
        UNION ALL SELECT w.polrelid, w.polqual::pg_catalog.text FROM pg_catalog.pg_policy w) w
      CROSS JOIN LATERAL pg_catalog.regexp_matches(
        w.tree, ':(?:funcid|aggfnoid|winfnoid) ([0-9]+)[[:space:]]', 'g') AS calls(parts)
      WHERE w.rel >= ${FIRST_USER_OID}::pg_catalog.int8
        AND w.rel::pg_catalog.text = ANY(${[...held]}::pg_catalog.text[])
  ), steps(oid) AS (
    SELECT oid FROM started
    UNION SELECT step.id::pg_catalog.oid FROM pg_catalog.pg_aggregate a
    CROSS JOIN LATERAL ${steps(tx)}
    WHERE a.aggfnoid::pg_catalog.oid >= ${FIRST_USER_OID}::pg_catalog.int8
  )
  SELECT ${routineColumns(tx)}, p.oid IN (SELECT oid FROM implied) AS implied
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang
  WHERE p.oid IN (SELECT oid FROM steps) AND ${unreviewedCode(tx)}`;

interface Found {
  readonly mentions: Map<string, ReadonlyArray<Mention> | undefined>;
  readonly routines: Map<string, Set<string>>;
  readonly relations: Map<string, ReadonlyArray<Relation>>;
  readonly builtins: Set<string>;
}

type Verdict = "certain" | "possible" | undefined;

function relationVerdict(
  relation: Relation,
  mention: Mention,
  known: (id: string) => Verdict
): Verdict {
  if (mention.schema !== undefined && mention.schema !== relation.schema) return undefined;
  const functions = relation.functions.map(known);

  // `tables` or `columns` alone is an ordinary name: information_schema isn't searched by default.
  if (relation.schema === "information_schema" && mention.schema === undefined)
    return mention.read ? "possible" : undefined;

  const reads = relation.system || relation.catalog || functions.includes("certain");

  if (!reads && !relation.unreviewed && functions.every((found) => found === undefined))
    return undefined;

  const found = relation.visible || mention.schema !== undefined;

  return mention.read && reads && found ? "certain" : "possible";
}

function mentionVerdict(found: Found, mention: Mention, known: (id: string) => Verdict): Verdict {
  const ids = [...(found.routines.get(mention.name) ?? [])].map(known);
  const relations = found.relations.get(mention.name) ?? [];
  const verdicts = relations.map((relation) => relationVerdict(relation, mention, known));

  if (verdicts.includes("certain") || (mention.called && ids.includes("certain"))) return "certain";

  return [...ids, ...verdicts].some((verdict) => verdict !== undefined) ||
    (mention.called && found.builtins.has(mention.name))
    ? "possible"
    : undefined;
}

/** Each function's verdict, passed on to its callers until nothing changes. */
function verdictsOf(found: Found) {
  const verdicts = new Map<string, Verdict>();

  for (const [id, names] of found.mentions) if (names === undefined) verdicts.set(id, "possible");

  for (let changed = true; changed;) {
    changed = false;

    for (const [id, names] of found.mentions) {
      if (names === undefined || verdicts.get(id) === "certain") continue;
      const all = names.map((mention) => mentionVerdict(found, mention, (of) => verdicts.get(of)));
      const verdict = all.includes("certain") ? "certain" : all.find((one) => one !== undefined);

      if (verdict === undefined || verdict === verdicts.get(id)) continue;
      verdicts.set(id, verdict);
      changed = true;
    }
  }

  return verdicts;
}

/** Adds what these names are to `found`, and answers the functions among them or behind their views. */
async function lookUp(tx: SQL, found: Found, names: ReadonlyArray<string>) {
  const relations = await relationsNamed(tx, names);

  for (const relation of relations)
    found.relations.set(relation.name, [...(found.relations.get(relation.name) ?? []), relation]);

  for (const { name } of await unreviewedBuiltins(tx, names)) found.builtins.add(name);
  const named = await routinesNamed(tx, names);

  for (const { id, name } of [...named, ...(await stepsNamed(tx, names))])
    found.routines.set(name, (found.routines.get(name) ?? new Set()).add(id));

  const behindViews = relations.flatMap(({ functions }) => functions);

  return behindViews.length === 0 ? named : [...named, ...(await roots(tx, behindViews, []))];
}

/** The functions in `started` that read a catalog, followed through the functions and views they name. */
async function follow(
  tx: SQL,
  mode: ReadMode,
  started: ReadonlyArray<Routine>
): Promise<CatalogReaders> {
  const found: Found = {
    mentions: new Map(),
    routines: new Map(),
    relations: new Map(),
    builtins: new Set(),
  };

  const asked = new Set<string>();
  let pending: ReadonlyArray<Routine> = started;

  for (let depth = 0; pending.length > 0; depth++) {
    for (const routine of pending)
      found.mentions.set(routine.id, depth === DEPTH ? undefined : mentions(routine, mode));

    const names = [
      ...new Set(
        pending.flatMap(({ id }) => (found.mentions.get(id) ?? []).map((mention) => mention.name))
      ),
    ].filter((name) => !asked.has(name));

    if (names.length === 0) break;

    for (const name of names) asked.add(name);

    pending = (await lookUp(tx, found, names)).filter(({ id }) => !found.mentions.has(id));
  }

  const verdicts = verdictsOf(found);
  const implied = started.some((routine) => routine.implied && verdicts.has(routine.id));
  const ids = [...found.mentions.keys()];

  return {
    certain: ids.filter((id) => verdicts.get(id) === "certain"),
    possible: implied ? ids : ids.filter((id) => verdicts.has(id)),
  };
}

/**
 * Asks which functions a statement could start that read a catalog; the same ones are followed once.
 * Nothing more is asked when the database has none to start.
 */
export function catalogReaders(tx: SQL, mode: ReadMode, called: ReadonlyArray<string>) {
  const followed = new Map<string, CatalogReaders>();

  return async (held: ReadonlyArray<string>): Promise<CatalogReaders> => {
    const started = await roots(tx, called, held);

    const key = started
      .map(({ id }) => id)
      .sort()
      .join(",");

    const readers = followed.get(key) ?? (await follow(tx, mode, started));
    followed.set(key, readers);

    return readers;
  };
}

/** What a database error may tell an agent: Polaris's words, the agent's own SQL, and names (V-525). */
import { Match, Option, Predicate, Schema } from "effect";
import type { serverEngine } from "./engine.ts";
import { MYSQL_TEXT, POSTGRES_CLASS_TEXT, POSTGRES_TEXT } from "./agentErrorText.ts";

/** The agent's statement, as it sent it. */
export interface AgentStatement {
  readonly engine: ReturnType<typeof serverEngine>;
  readonly sql: string;
  readonly database: string;
}

const Text = Schema.optionalKey(Schema.String);

const Code = Schema.optionalKey(Schema.Union([Schema.String, Schema.Number]));

export const ServerFailure = Schema.Struct({
  message: Text,
  code: Text,
  errno: Code,
  sqlState: Text,
  position: Code,
  where: Text,
  file: Text,
  table: Text,
  /** A plain JavaScript Error has a numeric one, its place in the source. */
  column: Code,
  constraint: Text,
});

export type ServerFailure = typeof ServerFailure.Type;

export interface AgentText {
  readonly message: string;
  /** The error is about the statement's text, so its position is too. */
  readonly inStatement: boolean;
  /** Something the database said was left out. */
  readonly withheld: boolean;
}

const stated = (message: string): AgentText => ({ message, inStatement: true, withheld: false });

const withheld = (message: string): AgentText => ({ message, inStatement: false, withheld: true });

const NAME_CHAR = String.raw`[\p{L}\p{N}_$]`;

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`);

/** `name` as the agent's SQL spells it; undefined when it isn't there as a whole word. */
function spelled(sql: string, name: string) {
  if (!/^[\p{L}_]/u.test(name) || name.length > 256) return undefined;

  return new RegExp(`(?<!${NAME_CHAR})${escaped(name)}(?!${NAME_CHAR})`, "iu").exec(sql)?.[0];
}

/** A name the server gave, when each of its parts is in the agent's SQL or is the database's name. */
function ownName({ sql, database }: AgentStatement, name: string) {
  const whole = spelled(sql, name);

  if (whole !== undefined) return whole;

  const parts = name
    .split(".")
    .map((part, i, all) =>
      i < all.length - 1 && part === database ? database : spelled(sql, part)
    );

  return parts.includes(undefined) ? undefined : parts.join(".");
}

/** The pattern's captures, all of them names the agent wrote. */
function ownNames(agent: AgentStatement, message: string, pattern: RegExp) {
  const captured = pattern.exec(message)?.slice(1);
  const names = captured?.map((name) => ownName(agent, name.replaceAll(/[`'"]/g, "")));

  return names?.every((name) => name !== undefined) === true ? names : undefined;
}

type Named = readonly [pattern: RegExp, say: (...names: ReadonlyArray<string>) => string];

/** The first pattern whose names are all the agent's own, said again in its spelling. */
function sayNamed(agent: AgentStatement, message: string, patterns: ReadonlyArray<Named>) {
  for (const [pattern, say] of patterns) {
    const names = ownNames(agent, message, pattern);

    if (names !== undefined) return say(...names);
  }

  return undefined;
}

const kinds = <K extends string>(
  list: ReadonlyArray<K>,
  named: (kind: K) => ReadonlyArray<Named>
): ReadonlyArray<Named> => list.flatMap(named);

const POSTGRES_NAMED = kinds(
  ["table", "view", "materialized view", "foreign table", "sequence", "schema", "function", "type"],
  (kind) => [
    [
      new RegExp(`^permission denied for ${kind} (.+)$`),
      (name) => `permission denied for ${kind} ${name}`,
    ],
    [new RegExp(`^must be owner of ${kind} (.+)$`), (name) => `must be owner of ${kind} ${name}`],
  ]
).concat(
  kinds(["relation", "table", "view", "index", "sequence", "schema", "type"], (kind) => [
    [new RegExp(`^${kind} "(.+)" does not exist$`), (name) => `${kind} "${name}" does not exist`],
    [new RegExp(`^${kind} "(.+)" already exists$`), (name) => `${kind} "${name}" already exists`],
  ]),
  kinds(["column", "constraint"], (kind) => [
    [
      new RegExp(`^${kind} "(.+)" of relation "(.+)" does not exist$`),
      (name, table) => `${kind} "${name}" of relation "${table}" does not exist`,
    ],
    [
      new RegExp(`^${kind} "(.+)" of relation "(.+)" already exists$`),
      (name, table) => `${kind} "${name}" of relation "${table}" already exists`,
    ],
  ])
);

/** The server sources that name a broken constraint; a function's own RAISE can name anything. */
const CONSTRAINT_FILES = new Set([
  "nbtinsert.c",
  "execMain.c",
  "execIndexing.c",
  "ri_triggers.c",
  "domains.c",
  "execExprInterp.c",
  "tablecmds.c",
  "tuplesort.c",
  "tuplesortvariants.c",
]);

function constraintNames({ file, table, column, constraint }: ServerFailure) {
  if (file === undefined || !CONSTRAINT_FILES.has(file)) return "";

  return [
    constraint === undefined ? "" : `, constraint "${constraint}"`,
    Predicate.isString(column) ? `, column "${column}"` : "",
    table === undefined ? "" : `, table "${table}"`,
  ].join("");
}

const TYPES =
  "smallint|integer|bigint|oid|numeric|real|double precision|money|boolean|uuid|json|jsonb|date|time|timestamp|timestamp with time zone|time with time zone|interval|inet|cidr|macaddr|bytea|bit|xml|point";

/** The type a value didn't fit: a fixed list, since the message goes on to quote the value. */
const postgresType = (message: string) =>
  new RegExp(`^invalid input syntax for type (${TYPES})(?::|$)`).exec(message)?.[1] ??
  new RegExp(`^(${TYPES}) out of range$`).exec(message)?.[1] ??
  new RegExp(` is out of range for type (${TYPES})$`).exec(message)?.[1];

/** Whether each quoted part is the agent's own text. */
const quotesOwnSql = (message: string, sql: string) => {
  // The token can hold quotes itself: `at or near ""Name""`.
  const near = / at or near "([\s\S]+)"$/.exec(message)?.[1];

  if (near !== undefined) return sql.includes(near);

  return [...message.matchAll(/"((?:[^"]|"")*)"/g)].every(
    ([, quoted = ""]) => quoted !== "" && sql.includes(quoted)
  );
};

/**
 * PostgreSQL gives a position when the statement's own text is wrong, before any row is read. A
 * type name parsed out of a row's value has one too, but then `where` says what was parsed.
 */
function statementText(error: ServerFailure, state: string, agent: AgentStatement) {
  const { message, position, where } = error;

  if (message === undefined || position === undefined || where !== undefined) return undefined;

  if (/^(?:42601|22)/.test(state)) return quotesOwnSql(message, agent.sql) ? message : undefined;

  return /^(?:42|0A)/.test(state) ? message : undefined;
}

function postgresText(error: ServerFailure, state: string, agent: AgentStatement): AgentText {
  const own =
    statementText(error, state, agent) ??
    (state.startsWith("42") ? sayNamed(agent, error.message ?? "", POSTGRES_NAMED) : undefined);

  if (own !== undefined) return { ...stated(own), inStatement: error.position !== undefined };
  const known = POSTGRES_TEXT.get(state);
  const type = state.startsWith("22") ? postgresType(error.message ?? "") : undefined;
  const text = known ?? POSTGRES_CLASS_TEXT.get(state.slice(0, 2)) ?? "The database refused this";

  // A function's RAISE picks its own code, so one Polaris doesn't know is shown only from the server.
  const code =
    known !== undefined || (error.file !== undefined && !error.file.startsWith("pl"))
      ? ` (${state})`
      : "";

  return withheld(
    `${text}${type === undefined ? "" : `, type ${type}`}${state.startsWith("23") ? constraintNames(error) : ""}${code}`
  );
}

const MYSQL_CLAUSES =
  "field list|where clause|on clause|order clause|group statement|having clause|from clause";

const inClause = (message: string) =>
  new RegExp(` in ('?(?:${MYSQL_CLAUSES})'?)(?: is ambiguous)?$`).exec(message)?.[1] ??
  "the statement";

const mysqlNamed = (code: string, message: string): ReadonlyArray<Named> =>
  Match.value(code).pipe(
    Match.when("1146", (): ReadonlyArray<Named> => [
      [/^Table '(.+)' doesn't exist$/, (table) => `Table '${table}' doesn't exist`],
    ]),
    Match.when("1054", (): ReadonlyArray<Named> => [
      [/^Unknown column '(.+)' in /, (name) => `Unknown column '${name}' in ${inClause(message)}`],
    ]),
    Match.when("1052", (): ReadonlyArray<Named> => [
      [/^Column '(.+)' in /, (name) => `Column '${name}' in ${inClause(message)} is ambiguous`],
    ]),
    Match.when("1060", (): ReadonlyArray<Named> => [
      [/^Duplicate column name '(.+)'$/, (name) => `Duplicate column name '${name}'`],
    ]),
    Match.when("1066", (): ReadonlyArray<Named> => [
      [/^Not unique table\/alias: '(.+)'$/, (name) => `Not unique table/alias: '${name}'`],
    ]),
    Match.when("1305", (): ReadonlyArray<Named> =>
      kinds(["FUNCTION", "PROCEDURE"], (kind) => [
        [new RegExp(`^${kind} (.+) does not exist$`), (name) => `${kind} ${name} does not exist`],
      ])
    ),
    Match.when("1142", (): ReadonlyArray<Named> =>
      kinds(["SELECT", "INSERT", "UPDATE", "DELETE", "REFERENCES", "TRIGGER"], (kind) => [
        [
          new RegExp(`^${kind} command denied to user .* for table (.+)$`),
          (table) => `${kind} is denied for table '${table}'`,
        ],
      ])
    ),
    Match.when("1143", (): ReadonlyArray<Named> =>
      kinds(["SELECT", "INSERT", "UPDATE", "REFERENCES"], (kind) => [
        [
          new RegExp(`^${kind} command denied to user .* for column '(.+)' in table '(.+)'$`),
          (column, table) => `${kind} is denied for column '${column}' in table '${table}'`,
        ],
      ])
    ),
    Match.orElse(() => [])
  );

/** Where a value didn't fit. The value comes first, so the names are read from the end. */
function mysqlPlace(message: string, agent: AgentStatement) {
  const [, column, row] = / for column '?([^' ]+)'? at row (\d{1,9})$/.exec(message) ?? [];
  const key = / for key '([^' ]+)'$/.exec(message)?.[1];
  const field = /^(?:Column|Field) '([^' ]+)' (?:cannot be null|doesn't have a default value)$/;
  const named = column ?? field.exec(message)?.[1];
  const name = named === undefined ? undefined : ownName(agent, named.replaceAll("`", ""));

  const place = [
    name === undefined ? "" : `, column '${name}'`,
    row === undefined ? "" : `, row ${row}`,
  ];

  for (const part of key?.split(".") ?? []) {
    const own = spelled(agent.sql, part);

    if (own !== undefined) place.push(`, '${own}'`);
  }

  return place.join("");
}

/** Text around MySQL's syntax error, cut from the statement as sent; "" at its end. */
function mysqlNear(message: string, sql: string) {
  const near = / near '([\s\S]*)' at line \d+$/.exec(message)?.[1]?.replace(/\ufffd+$/, "");

  if (near === undefined) return undefined;
  const at = `${sql}\n) AS polaris_capped LIMIT 0`.lastIndexOf(near);

  return at < 0 ? undefined : sql.slice(at, at + near.length);
}

function mysqlText(
  message: string,
  code: string,
  agent: AgentStatement,
  sent: string | undefined
): AgentText {
  if (code === "1064") {
    const near = mysqlNear(message, sent ?? agent.sql) ?? mysqlNear(message, agent.sql);

    return {
      message: `You have an error in your SQL syntax${near === undefined ? "" : near === "" ? " at the end of the statement" : ` near '${near}'`}`,
      inStatement: true,
      withheld: near === undefined,
    };
  }

  const named = sayNamed(agent, message, mysqlNamed(code, message));

  if (named !== undefined) return stated(named);

  return withheld(
    `${MYSQL_TEXT.get(code) ?? "The database refused this statement"}${mysqlPlace(message, agent)} (${code})`
  );
}

/** What to tell the agent; `sent` is the statement Polaris built, when it isn't the agent's own. */
export function agentText(
  error: ServerFailure,
  state: string,
  agent: AgentStatement,
  sent: string | undefined
): AgentText {
  // SQLSTATEs are five characters and MySQL's codes are numbers; anything else isn't the server's.
  if (agent.engine === "postgres" && /^[0-9A-Z]{5}$/.test(state))
    return postgresText(error, state, agent);

  if (agent.engine === "mysql" && /^\d{4,5}$/.test(state))
    return mysqlText(error.message ?? "", state, agent, sent);

  return withheld("The database query failed.");
}

export const serverFailure = (cause: unknown): ServerFailure =>
  Option.getOrElse(Schema.decodeUnknownOption(ServerFailure)(cause), () => ({}));

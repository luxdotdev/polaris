import { catalogDefault } from "./catalogDefaults.ts";
import { credentialColumn, credentialTable } from "./writeRedaction.ts";
import type { TransactionSQL } from "bun";
import { catalogReadRefused, mysqlQuote, projectCatalog } from "./catalogRead.ts";
import { identifierText, type Tokens } from "./readProjection.ts";
import { isIdentifier, symbol, word } from "./readShape.ts";
import { readTokens, type ReadMode } from "./readTokens.ts";

const INFORMATION = new Map(
  Object.entries({
    schemata: "CATALOG_NAME SCHEMA_NAME DEFAULT_CHARACTER_SET_NAME DEFAULT_COLLATION_NAME".split(
      " "
    ),
    tables:
      "TABLE_CATALOG TABLE_SCHEMA TABLE_NAME TABLE_TYPE ENGINE ROW_FORMAT TABLE_ROWS AVG_ROW_LENGTH DATA_LENGTH MAX_DATA_LENGTH INDEX_LENGTH DATA_FREE TABLE_COLLATION".split(
        " "
      ),
    columns:
      "TABLE_CATALOG TABLE_SCHEMA TABLE_NAME COLUMN_NAME ORDINAL_POSITION IS_NULLABLE DATA_TYPE CHARACTER_MAXIMUM_LENGTH CHARACTER_OCTET_LENGTH NUMERIC_PRECISION NUMERIC_SCALE DATETIME_PRECISION CHARACTER_SET_NAME COLLATION_NAME COLUMN_TYPE COLUMN_KEY COLUMN_DEFAULT EXTRA".split(
        " "
      ),
    views: "TABLE_CATALOG TABLE_SCHEMA TABLE_NAME IS_UPDATABLE".split(" "),
    statistics:
      "TABLE_CATALOG TABLE_SCHEMA TABLE_NAME NON_UNIQUE INDEX_SCHEMA INDEX_NAME SEQ_IN_INDEX COLUMN_NAME COLLATION CARDINALITY SUB_PART NULLABLE INDEX_TYPE IS_VISIBLE".split(
        " "
      ),
    table_constraints:
      "CONSTRAINT_CATALOG CONSTRAINT_SCHEMA CONSTRAINT_NAME TABLE_SCHEMA TABLE_NAME CONSTRAINT_TYPE ENFORCED".split(
        " "
      ),
    key_column_usage:
      "CONSTRAINT_CATALOG CONSTRAINT_SCHEMA CONSTRAINT_NAME TABLE_CATALOG TABLE_SCHEMA TABLE_NAME COLUMN_NAME ORDINAL_POSITION POSITION_IN_UNIQUE_CONSTRAINT REFERENCED_TABLE_SCHEMA REFERENCED_TABLE_NAME REFERENCED_COLUMN_NAME".split(
        " "
      ),
    referential_constraints:
      "CONSTRAINT_CATALOG CONSTRAINT_SCHEMA CONSTRAINT_NAME UNIQUE_CONSTRAINT_CATALOG UNIQUE_CONSTRAINT_SCHEMA UNIQUE_CONSTRAINT_NAME MATCH_OPTION UPDATE_RULE DELETE_RULE TABLE_NAME REFERENCED_TABLE_NAME".split(
        " "
      ),
  })
);

const SYSTEM = new Set(["information_schema", "performance_schema", "mysql", "sys"]);

/** MySQL folds `İ` to `i` where JavaScript keeps its dot, so `İnformation_schema` names the catalog. */
export const foldMysql = (name: string) => name.toLowerCase().replaceAll("i\u0307", "i");

export const mysqlSystemSchema = (schema: string) => SYSTEM.has(foldMysql(schema));

/** `8.0.46-0ubuntu1` as 80046, to compare. */
export const mysqlVersion = (text: string) => {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(text);

  return parts === null
    ? undefined
    : Number(parts[1]) * 10_000 + Number(parts[2]) * 100 + Number(parts[3]);
};

export function mysqlCatalogColumns(schema: string, table: string) {
  const name = table.toLowerCase();

  return schema.toLowerCase() === "information_schema" ? INFORMATION.get(name) : undefined;
}

const NUMERIC = new Set(
  "TABLE_ROWS AVG_ROW_LENGTH DATA_LENGTH MAX_DATA_LENGTH INDEX_LENGTH DATA_FREE ORDINAL_POSITION CHARACTER_MAXIMUM_LENGTH CHARACTER_OCTET_LENGTH NUMERIC_PRECISION NUMERIC_SCALE DATETIME_PRECISION NON_UNIQUE SEQ_IN_INDEX CARDINALITY SUB_PART POSITION_IN_UNIQUE_CONSTRAINT".split(
    " "
  )
);

const mysqlBytes = (text: string) => `X'${Buffer.from(text).toString("hex")}'`;

const mysqlText = (text: string) => `CONVERT(${mysqlBytes(text)} USING utf8mb4)`;

const EXTRA = [
  "auto_increment",
  "DEFAULT_GENERATED",
  "STORED GENERATED",
  "VIRTUAL GENERATED",
  "INVISIBLE",
  "on update CURRENT_TIMESTAMP",
];

function mysqlFact(column: string, enumVisible: string) {
  const name = mysqlQuote(column);

  if (NUMERIC.has(column)) return name;
  let value = name;

  if (column === "COLUMN_TYPE")
    value = `CASE WHEN DATA_TYPE IN ('enum', 'set') AND NOT (${enumVisible}) THEN DATA_TYPE ELSE ${name} END`;
  else if (column === "COLUMN_DEFAULT") value = catalogDefault(name, "mysql");
  else if (column === "EXTRA")
    value = `CONCAT_WS(' ', ${EXTRA.map((part) => `IF(LOCATE('${part}', EXTRA) > 0, '${part}', NULL)`).join(", ")})`;

  return `CAST(${value} AS CHAR CHARACTER SET utf8mb4) AS ${name}`;
}

function mysqlFacts(schema: string, table: string, enumVisible: string) {
  const columns = mysqlCatalogColumns(schema, table);

  if (columns === undefined) throw catalogReadRefused();
  const projection = columns.map((column) => mysqlFact(column, enumVisible));

  return `SELECT ${projection.join(", ")} FROM ${mysqlQuote(schema)}.${mysqlQuote(table)}`;
}

const namesColumn = (column: string) =>
  credentialColumn(column) || credentialColumn(column.replace(/[^\p{L}\p{N}_]/gu, ""));

/** Match schema identities, not enum values; unlisted identities keep only the type name. */
async function visibleEnumColumns(tx: TransactionSQL) {
  const rows = await tx<Array<{ schema_name: string; table_name: string; column_name: string }>>`
    SELECT CAST(TABLE_SCHEMA AS CHAR) AS schema_name, CAST(TABLE_NAME AS CHAR) AS table_name,
      CAST(COLUMN_NAME AS CHAR) AS column_name FROM information_schema.COLUMNS
    WHERE DATA_TYPE IN ('enum', 'set') LIMIT 256`;

  const identities = rows.flatMap(({ schema_name, table_name, column_name }) => {
    if (namesColumn(column_name) || credentialTable({ schema: schema_name, table: table_name }))
      return [];

    return [`(${mysqlBytes(schema_name)},${mysqlBytes(table_name)},${mysqlBytes(column_name)})`];
  });

  return identities.length === 0
    ? "FALSE"
    : `(BINARY TABLE_SCHEMA,BINARY TABLE_NAME,BINARY COLUMN_NAME) IN (${identities.join(",")})`;
}

function showTables(tokens: Tokens, database: string) {
  if (tokens.length === 4 && word(tokens[2], "from", "in"))
    database = identifierText(tokens[3]) ?? "";
  else if (tokens.length !== 2) return undefined;

  if (database === "") return undefined;

  return `SELECT TABLE_NAME AS ${mysqlQuote(`Tables_in_${database}`)}
    FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${mysqlText(database)} ORDER BY TABLE_NAME`;
}

function showColumns(tokens: Tokens, database: string) {
  const first = identifierText(tokens[0]);
  const qualified = tokens.length === 3 && symbol(tokens[1], ".");
  const within = tokens.length === 3 && word(tokens[1], "from", "in");
  const tail = identifierText(tokens[2]);
  const schema = qualified ? first : within ? tail : database;
  const table = qualified ? tail : first;

  if (table === undefined || schema === undefined || (tokens.length !== 1 && !qualified && !within))
    return undefined;

  return `SELECT COLUMN_NAME AS Field, COLUMN_TYPE AS Type, IS_NULLABLE AS \`Null\`,
    COLUMN_KEY AS \`Key\`, COLUMN_DEFAULT AS \`Default\`, EXTRA AS Extra FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = ${mysqlText(schema)} AND TABLE_NAME = ${mysqlText(table)} ORDER BY ORDINAL_POSITION`;
}

/** The bounded SELECT equivalents of the standard bare MySQL metadata statements. */
export function mysqlCatalogStatement(sql: string, mode: ReadMode, database: string) {
  const tokens = readTokens(sql, mode) ?? [];

  if (word(tokens[0], "describe", "desc")) return showColumns(tokens.slice(1), database);

  if (!word(tokens[0], "show")) return undefined;

  if (word(tokens[1], "tables")) return showTables(tokens, database);

  return word(tokens[1], "columns", "fields") && word(tokens[2], "from", "in")
    ? showColumns(tokens.slice(3), database)
    : undefined;
}

export async function mysqlCatalogRead(
  tx: TransactionSQL,
  sql: string,
  mode: ReadMode,
  database: string
) {
  let withColumns = false;

  const project = (enumVisible: string) =>
    projectCatalog(sql, mode, {
      force: mysqlSystemSchema(database),
      nested: true,
      quote: mysqlQuote,
      watches: (tokens, i) => isIdentifier(tokens[i]) && mysqlSystemSchema(tokens[i]!.lower),
      project: (source) => {
        if (!("table" in source)) return undefined;
        const schema = source.schema ?? database;

        if (!mysqlSystemSchema(schema)) return undefined;
        withColumns ||= source.table.toLowerCase() === "columns";

        return mysqlFacts(schema, source.table, enumVisible);
      },
    });

  const projected = project("FALSE");

  if (projected === sql) return sql;
  const [server] = await tx<Array<{ version: string }>>`SELECT CAST(VERSION() AS CHAR) AS version`;
  const version = server?.version ?? "unknown";

  if (!/^(?:8\.(?:0|4)|9\.\d+)\.\d+(?:$|[-+])/.test(version) || /mariadb/i.test(version))
    throw catalogReadRefused(`MySQL ${version} is not supported for agent catalog reads.`);

  return withColumns ? project(await visibleEnumColumns(tx)) : projected;
}

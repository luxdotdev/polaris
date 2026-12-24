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
      "TABLE_CATALOG TABLE_SCHEMA TABLE_NAME COLUMN_NAME ORDINAL_POSITION IS_NULLABLE DATA_TYPE CHARACTER_MAXIMUM_LENGTH CHARACTER_OCTET_LENGTH NUMERIC_PRECISION NUMERIC_SCALE DATETIME_PRECISION CHARACTER_SET_NAME COLLATION_NAME COLUMN_TYPE COLUMN_KEY".split(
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

export const mysqlSystemSchema = (schema: string) => SYSTEM.has(schema.toLowerCase());

export function mysqlCatalogColumns(schema: string, table: string) {
  const name = table.toLowerCase();

  return schema.toLowerCase() === "information_schema" ? INFORMATION.get(name) : undefined;
}

const NUMERIC = new Set(
  "TABLE_ROWS AVG_ROW_LENGTH DATA_LENGTH MAX_DATA_LENGTH INDEX_LENGTH DATA_FREE ORDINAL_POSITION CHARACTER_MAXIMUM_LENGTH CHARACTER_OCTET_LENGTH NUMERIC_PRECISION NUMERIC_SCALE DATETIME_PRECISION NON_UNIQUE SEQ_IN_INDEX CARDINALITY SUB_PART POSITION_IN_UNIQUE_CONSTRAINT".split(
    " "
  )
);

function mysqlFacts(schema: string, table: string) {
  const columns = mysqlCatalogColumns(schema, table);

  if (columns === undefined) throw catalogReadRefused();

  const projection = columns.map((column) => {
    const name = mysqlQuote(column);

    if (NUMERIC.has(column)) return name;

    const value =
      column === "COLUMN_TYPE"
        ? `CASE WHEN DATA_TYPE IN ('enum', 'set') THEN DATA_TYPE ELSE ${name} END`
        : name;

    return `CAST(${value} AS CHAR CHARACTER SET utf8mb4) AS ${name}`;
  });

  return `SELECT ${projection.join(", ")} FROM ${mysqlQuote(schema)}.${mysqlQuote(table)}`;
}

const mysqlText = (text: string) =>
  `CONVERT(X'${Buffer.from(text).toString("hex")}' USING utf8mb4)`;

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
    COLUMN_KEY AS \`Key\`, NULL AS \`Default\` FROM information_schema.COLUMNS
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
  const projected = projectCatalog(sql, mode, {
    force: mysqlSystemSchema(database),
    quote: mysqlQuote,
    watches: (tokens, i) => isIdentifier(tokens[i]) && mysqlSystemSchema(tokens[i]!.lower),
    project: (source) => {
      if (!("table" in source)) return undefined;
      const schema = source.schema ?? database;

      return mysqlSystemSchema(schema) ? mysqlFacts(schema, source.table) : undefined;
    },
  });

  if (projected === sql) return sql;
  const [server] = await tx<Array<{ version: string }>>`SELECT CAST(VERSION() AS CHAR) AS version`;

  if (!/^8\.4\.\d+(?:$|[-+])/.test(server?.version ?? "")) throw catalogReadRefused();

  return projected;
}

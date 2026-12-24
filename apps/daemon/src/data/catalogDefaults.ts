export const SAFE_DEFAULT = [
  "null",
  "true",
  "false",
  "0",
  "1",
  "current_timestamp",
  "current_date",
  "current_time",
];

/** Server projections admit only the SQLite display rule's scalar defaults and known SQL spellings. */
export function catalogDefault(column: string, engine: "postgres" | "mysql") {
  const scalars = SAFE_DEFAULT.map((value) => `'${value}'`).join(", ");

  const harmless =
    engine === "postgres"
      ? `(lower(${column}) IN (${scalars}) OR ${column} IN ($$''$$, $$''::text$$, $$''::character varying$$))`
      : `(BINARY LOWER(${column}) IN (${scalars}, '', 'current_timestamp()', 'current_date()', 'current_time()'))`;

  return `CASE WHEN ${column} IS NULL OR ${harmless} THEN ${column} ELSE '[redacted]' END`;
}

/** A function call in every clause a SELECT has, per dialect; `F()` stands for the call. */

/** The tables the clauses read; `k` indexes `id`. */
export const CLAUSE_TABLES = {
  mysql: [
    "CREATE TABLE sc_orders (id int PRIMARY KEY, total int, KEY k (id))",
    "CREATE TABLE sc_items (id int PRIMARY KEY, price int)",
  ],
  postgres: [
    "CREATE TABLE sc_orders (id int PRIMARY KEY, total int)",
    "CREATE TABLE sc_items (id int PRIMARY KEY, price int)",
  ],
} as const;

type Clause = readonly [name: string, sql: string, since?: number];

const SHARED: ReadonlyArray<Clause> = [
  ["select list", "SELECT F() AS n FROM sc_orders"],
  ["select list without FROM", "SELECT F() AS n"],
  ["DISTINCT", "SELECT DISTINCT F() AS n FROM sc_orders"],
  ["aggregate", "SELECT sum(F()) AS n FROM sc_orders"],
  ["CASE", "SELECT CASE WHEN F() > 0 THEN id ELSE total END AS n FROM sc_orders"],
  ["scalar subquery", "SELECT (SELECT F()) AS n FROM sc_orders"],
  ["OVER PARTITION BY", "SELECT sum(id) OVER (PARTITION BY F()) AS n FROM sc_orders"],
  ["OVER ORDER BY", "SELECT sum(id) OVER (PARTITION BY id ORDER BY F()) AS n FROM sc_orders"],
  ["derived table", "SELECT d.n FROM (SELECT F() AS n) AS d"],
  ["derived table with columns", "SELECT d.n FROM (SELECT F()) AS d(n)"],
  ["derived table after a comma", "SELECT d.n FROM sc_orders, (SELECT F() AS n) d"],
  ["LATERAL", "SELECT d.n FROM sc_orders o, LATERAL (SELECT o.id + F() AS n) AS d", 80_031],
  ["JOIN ON", "SELECT o.id FROM sc_orders o JOIN sc_items i ON i.id = F()"],
  [
    "second JOIN ON",
    "SELECT o.id FROM sc_orders o LEFT JOIN sc_items i ON i.id = o.id LEFT JOIN sc_items j ON j.id = F()",
  ],
  [
    "bracketed JOIN ON",
    "SELECT o.id FROM (sc_orders o JOIN sc_items i ON i.id = F()) CROSS JOIN sc_items j",
  ],
  ["WHERE", "SELECT id FROM sc_orders WHERE id = F()"],
  ["WHERE after USING", "SELECT id FROM sc_orders JOIN sc_items USING (id) WHERE id = F()"],
  ["IN subquery", "SELECT id FROM sc_orders WHERE id IN (SELECT F())"],
  [
    "EXISTS subquery",
    "SELECT id FROM sc_orders WHERE EXISTS (SELECT 1 FROM sc_items WHERE id = F())",
  ],
  ["GROUP BY", "SELECT count(*) AS n FROM sc_orders GROUP BY F() + id"],
  ["HAVING", "SELECT id FROM sc_orders GROUP BY id HAVING F() > 0"],
  ["HAVING alone", "SELECT count(*) AS n FROM sc_orders HAVING F() > 0"],
  ["WINDOW", "SELECT sum(id) OVER w AS n FROM sc_orders WINDOW w AS (PARTITION BY F())"],
  ["WINDOW ORDER BY", "SELECT sum(id) OVER w AS n FROM sc_orders WINDOW w AS (ORDER BY F())"],
  [
    "second WINDOW",
    "SELECT sum(id) OVER v AS n FROM sc_orders o WINDOW w AS (ORDER BY id), v AS (PARTITION BY F())",
  ],
  [
    "WINDOW after ON",
    "SELECT sum(o.id) OVER v AS n FROM sc_orders o JOIN sc_items i ON i.id = o.id WINDOW w AS (ORDER BY o.id), v AS (PARTITION BY F())",
  ],
  [
    "WINDOW after a derived table",
    "SELECT sum(id) OVER w AS n FROM (SELECT id FROM sc_orders) d WINDOW w AS (PARTITION BY F())",
  ],
  [
    "WINDOW after WHERE",
    "SELECT sum(id) OVER w AS n FROM sc_orders WHERE id > 0 WINDOW w AS (PARTITION BY F())",
  ],
  ["ORDER BY", "SELECT id FROM sc_orders ORDER BY F() + id"],
  ["ORDER BY before LIMIT", "SELECT id FROM sc_orders ORDER BY F() + id LIMIT 1"],
  ["UNION", "SELECT id FROM sc_orders UNION SELECT F()"],
  ["UNION in brackets", "(SELECT id FROM sc_orders) UNION ALL (SELECT F())"],
  [
    "UNION after a join",
    "SELECT o.id FROM sc_orders o JOIN sc_items i ON i.id = 1 UNION SELECT F()",
  ],
  ["INTERSECT", "SELECT id FROM sc_orders INTERSECT SELECT F()", 80_031],
  ["EXCEPT", "SELECT id FROM sc_orders EXCEPT SELECT F()", 80_031],
  ["CTE", "WITH c AS (SELECT F() AS n) SELECT n FROM c"],
  ["CTE with columns", "WITH c(n) AS (SELECT F()) SELECT n FROM c"],
  [
    "recursive CTE",
    "WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + F() + 100 FROM c WHERE n < 3) SELECT n FROM c",
  ],
  ["SELECT over a CTE", "WITH c AS (SELECT 1 AS n) SELECT n FROM c WHERE n = F()"],
];

const MYSQL: ReadonlyArray<Clause> = [
  ["DISTINCTROW", "SELECT DISTINCTROW F() AS n FROM sc_orders"],
  ["GROUP_CONCAT ORDER BY", "SELECT group_concat(id ORDER BY F()) AS n FROM sc_orders"],
  ["STRAIGHT_JOIN ON", "SELECT o.id FROM sc_orders o STRAIGHT_JOIN sc_items i ON i.id = F()"],
  ["ODBC join", "SELECT o.id FROM {oj sc_orders o LEFT JOIN sc_items i ON i.id = F()}"],
  [
    "JSON_TABLE",
    "SELECT j.n FROM JSON_TABLE(json_array(F()), '$[*]' COLUMNS (n int PATH '$')) AS j",
  ],
  ["WHERE after an index hint", "SELECT id FROM sc_orders USE INDEX (k) WHERE id = F()"],
  [
    "WINDOW after an index hint",
    "SELECT sum(id) OVER w AS n FROM sc_orders USE INDEX FOR ORDER BY (k) WINDOW w AS (PARTITION BY F())",
  ],
  [
    "ON after an index hint",
    "SELECT o.id FROM sc_orders o FORCE INDEX FOR JOIN (k) JOIN sc_items i ON i.id = F()",
  ],
  ["WITH ROLLUP", "SELECT id FROM sc_orders GROUP BY id, F() WITH ROLLUP"],
  [
    "UNION of VALUES",
    "SELECT o.id FROM sc_orders o JOIN sc_items i ON i.id = 1 UNION VALUES ROW(1), ROW(F())",
    80_031,
  ],
];

const POSTGRES: ReadonlyArray<Clause> = [
  ["DISTINCT ON", "SELECT DISTINCT ON (F()) id FROM sc_orders"],
  ["aggregate ORDER BY", "SELECT array_agg(id ORDER BY F())::text AS n FROM sc_orders"],
  ["FILTER", "SELECT count(*) FILTER (WHERE id = F())::int AS n FROM sc_orders"],
  ["WITHIN GROUP", "SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY F()) AS n FROM sc_orders"],
  ["array subscript", "SELECT (ARRAY[1, 2])[F()] AS n FROM sc_orders"],
  ["function in FROM", "SELECT n FROM F() AS f(n)"],
  ["ROWS FROM", "SELECT n FROM ROWS FROM (generate_series(1, 2), F()) AS f(m, n)"],
  ["LATERAL function", "SELECT n FROM sc_orders, LATERAL F() AS f(n)"],
  ["function argument in FROM", "SELECT n FROM sc_orders, generate_series(1, F()) AS f(n)"],
  [
    "GROUPING SETS",
    "SELECT count(*)::int AS n FROM sc_orders GROUP BY GROUPING SETS ((F()), (id))",
  ],
  ["ROLLUP", "SELECT count(*)::int AS n FROM sc_orders GROUP BY ROLLUP (F())"],
  [
    "WINDOW frame",
    "SELECT sum(id) OVER w AS n FROM sc_orders WINDOW w AS (ORDER BY id ROWS F() PRECEDING)",
  ],
  ["LIMIT", "SELECT id FROM sc_orders LIMIT F()"],
  ["OFFSET", "SELECT id FROM sc_orders OFFSET F()"],
  ["FETCH", "SELECT id FROM sc_orders FETCH FIRST (F()) ROWS ONLY"],
  ["VALUES", "VALUES (1), (F())"],
  ["ORDER BY after TABLE", "TABLE sc_orders ORDER BY F()"],
];

/** What only a server with this option runs. */
export const QUALIFY = [
  "SELECT id FROM sc_orders QUALIFY row_number() OVER (ORDER BY id) = F()",
  "SELECT o.id FROM sc_orders o JOIN sc_items i ON i.id = o.id QUALIFY (F()) = row_number() OVER (ORDER BY o.id)",
];

/** PostgreSQL's sampling functions aren't reviewed, so an agent's own statement can't use one. */
export const TABLESAMPLE = "SELECT id FROM sc_orders TABLESAMPLE BERNOULLI (F()) REPEATABLE (1)";

/** Clauses only a statement ends with, which no view keeps. */
export const MYSQL_STATEMENTS: ReadonlyArray<Clause> = [
  ["VALUES", "VALUES ROW(1), ROW(F())", 80_031],
  ["ORDER BY after TABLE", "TABLE sc_orders ORDER BY F()", 80_031],
];

export const CLAUSES = {
  mysql: [...SHARED, ...MYSQL],
  postgres: [...SHARED, ...POSTGRES],
};

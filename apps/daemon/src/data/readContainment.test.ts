import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { containmentInput, looseName, readContainment } from "./readShape.ts";
import { readTokens, type ReadMode } from "./readTokens.ts";

const sqlite = { engine: "sqlite" } as const;

const mysql = { engine: "mysql", sqlMode: "" } as const;

const hiddenSources = new Set(["users"]);

const mask = (sql: string, columns: string[], mode: ReadMode = sqlite) => {
  const tokens = readTokens(sql, mode);
  const input = tokens && containmentInput(tokens, sql, mode, false);

  return (
    input &&
    readContainment(input, mode, columns, (name) => looseName(name) === "password", hiddenSources)
  );
};

test.each([
  ["SELECT password AS label, email AS contact FROM users", ["label", "contact"], [true, false]],
  [
    "SELECT email FROM (users JOIN orders ON password IS NULL) WHERE password IS NULL",
    ["email"],
    [false],
  ],
  [
    "SELECT email, * FROM users ORDER BY password",
    ["email", "id", "email", "password"],
    [false, false, false, true],
  ],
  [
    "SELECT email, users.*, password AS label, orders.*, total FROM users, orders",
    ["email", "id", "email", "password", "label", "order_id", "id", "total"],
    [false, false, true, true, true, true, false, false],
  ],
  ["SELECT 'password', email FROM users", ["'password'", "email"], [true, false]],
  ["SELECT email AS `Émail`, id FROM users", ["Émail", "id"], [true, false]],
  [
    "SELECT email FROM users UNION ALL SELECT email FROM users WHERE name = 'password'",
    ["email"],
    [false],
  ],
  ["WITH c AS (SELECT id * 2 AS doubled FROM users) SELECT doubled FROM c", ["doubled"], [false]],
  [
    "SELECT (SELECT count(*) FROM users) AS n, EXISTS (SELECT * FROM users) AS present",
    ["n", "present"],
    [false, false],
  ],
  ["SELECT email FROM users WHERE id IN (SELECT order_ids.* FROM order_ids)", ["email"], [false]],
  [
    "SELECT email FROM users WHERE id IN (SELECT id FROM orders) AND password IS NULL",
    ["email"],
    undefined,
  ],
  ["WITH c AS (SELECT * FROM users) SELECT email FROM c", ["email"], undefined],
  ["SELECT email FROM users UNION ALL SELECT * FROM users", ["email"], undefined],
  ["SELECT email FROM users WHERE id IN (SELECT 1) AND name = 'unclosed", ["email"], undefined],
] satisfies Array<[string, string[], boolean[] | undefined]>)(
  "containment: %s",
  (sql, columns, expected) => {
    expect(mask(sql, columns)).toEqual(expected);
  }
);

test.each([
  "SELECT email FROM users /*!80000 WHERE 1 */",
  "SELECT email, 'unrecognized\\q' AS label FROM users",
  "SELECT email, @counter AS n FROM users",
  "TABLE users",
])("MySQL containment declines %s", (sql) => {
  expect(mask(sql, ["email"], mysql)).toBeUndefined();
});

const quote = gen.constantFrom<[string, string]>(["", ""], ['"', '"'], ["`", "`"], ["[", "]"]);

const bits = gen.int({ min: 0, max: 255 });

propTest(
  "containment distinguishes a flat item's tokens from a complex statement's tokens",
  { seed: 0x1643538n },
  property(gen.tuple(quote, bits), ([[open, close], casing]) => {
    const field = (name: string) =>
      open +
      Array.from(name, (c, i) => (((casing >> i) & 1) === 0 ? c : c.toUpperCase())).join("") +
      close;

    const publicItem = field("email");
    const filter = `${field("password")} IS NULL`;

    expect(mask(`SELECT ${publicItem} FROM users WHERE ${filter}`, ["email"])).toEqual([false]);
    expect(
      mask(`WITH c AS (SELECT ${publicItem} FROM users WHERE ${filter}) SELECT email FROM c`, [
        "email",
      ])
    ).toBeUndefined();
  })
);

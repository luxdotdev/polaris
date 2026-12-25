import { expect, test } from "bun:test";
import { attributes } from "../traces/redact.ts";
import { masker } from "./record.ts";

// Split and built at runtime so that secret scanners don't flag the fixtures.
const value = ["Zx9Qk7Lm2V", "p4Rt8WsY3nB"].join("");

const shopify = (kind: string) => ["shp", kind, "_", "ab09".repeat(8)].join("");

const cases: ReadonlyArray<readonly [id: string, text: string, expected: string]> = [
  ["V-259", "https://h/reset/token%3DActualSecret/x", "https://h/reset/token%3D[redacted]/x"],
  ["V-259", "https://h/reset/token%253DActualSecret/x", "https://h/reset/token%253D[redacted]/x"],
  ["V-260", "bob:hunter2@10.0.0.1", "bob:[redacted]@10.0.0.1"],
  ["V-260", "bob:123456@db.internal", "bob:[redacted]@db.internal"],
  ["V-260", "sqlplus 'scott/ti ger@db'", "sqlplus 'scott/[redacted]@db'"],
  ["V-529", `access_token ${value}`, "access_token [redacted]"],
  ["V-529", `refresh_token ${value}`, "refresh_token [redacted]"],
  ["V-529", `db_password ${value}`, "db_password [redacted]"],
  ["V-529", `client_secret ${value}`, "client_secret [redacted]"],
  ["V-529", `ENV GITHUB_TOKEN ${value}`, "ENV GITHUB_TOKEN [redacted]"],
  ["V-529", shopify("ss"), "[redacted]"],
  ["V-529", shopify("ca"), "[redacted]"],
];

test.each(cases)(
  "the Send Log and trace attributes hide it too (%s): %s",
  (_id, text, expected) => {
    const log = masker([]);

    expect(log.body(text)).toBe(expected);
    expect(log.body(JSON.stringify({ note: text }))).toBe(JSON.stringify({ note: expected }));
    expect(log.headers([{ name: "X-Note", value: text }])).toEqual([
      { name: "X-Note", value: expected },
    ]);
    expect(attributes([{ key: "note", value: { stringValue: text } }])).toEqual({ note: expected });
  }
);

test("V-259: a logged URL or path hides a value after an encoded `=`", () => {
  for (const equals of ["%3D", "%253D"]) {
    const path = `/reset/token${equals}ActualSecret/x`;

    expect(masker([]).url(`https://h${path}`)).not.toContain("ActualSecret");
    expect(masker([]).path(path)).not.toContain("ActualSecret");
  }
});

test("V-260: an Oracle login with a blank is hidden whole in an argv attribute", () => {
  const argv = ["sqlplus", "scott/ti ger@db"].map((stringValue) => ({ stringValue }));

  expect(attributes([{ key: "argv", value: { arrayValue: { values: argv } } }])).toEqual({
    argv: "sqlplus 'scott/[redacted]@db'",
  });
});

import { expect, test } from "bun:test";
import { attributes } from "../traces/redact.ts";
import { masker } from "./record.ts";
import { scrubPathAndQuery } from "./scrub.ts";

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

const attribute = (key: string, stringValue: string) =>
  attributes([{ key, value: { stringValue } }]);

const named: ReadonlyArray<readonly [name: string, hidden: string, shown: string]> = [
  ["pin", "1234", "12"],
  ["seed", value, "42"],
  ["user_salt", value, "none"],
  ["sas", value, "airline"],
  ["bearer", value, "string"],
];

test.each(named)(
  "V-529: %s is judged with its name in attributes and bodies",
  (name, hidden, shown) => {
    expect(attribute(name, hidden)).toEqual({ [name]: "[redacted]" });
    expect(attribute(`user.${name}`, hidden)).toEqual({ [`user.${name}`]: "[redacted]" });
    expect(attribute(name, shown)).toEqual({ [name]: shown });

    // Beside a field that is scrubbed anyway, and without one.
    for (const rest of [{}, { token: "abc" }]) {
      const scrubbed = "token" in rest ? { token: "[redacted]" } : {};

      const body = (field: string) =>
        masker([]).body(JSON.stringify({ a: { [name]: field }, ...rest }));

      expect(body(hidden)).toBe(JSON.stringify({ a: { [name]: "[redacted]" }, ...scrubbed }));
      expect(body(shown)).toBe(JSON.stringify({ a: { [name]: shown }, ...scrubbed }));
    }
  }
);

test("V-529: a PIN that is a number is hidden too", () => {
  expect(attributes([{ key: "pin", value: { intValue: "1234" } }])).toEqual({ pin: "[redacted]" });
  expect(masker([]).body('{"pin":1234,"count":1234,"token":"abc"}')).toBe(
    '{"pin":"[redacted]","count":1234,"token":"[redacted]"}'
  );
  expect(masker([]).body("pin=1234&page=2")).toBe("pin=[redacted]&page=2");
});

test.each([
  [
    "url.query",
    "next=https%3A%2F%2Fbob%3Ahunter2%40db.internal%2F&page=2",
    "next=[redacted]&page=2",
  ],
  ["url.query", "?variables=%7B%22password%22%3A%22hunter2%22%7D", "?variables=[redacted]"],
  ["http.request.url.query", "code=hunter2&password='a b'", "code=[redacted]&password=[redacted]"],
  ["http.target", "/cb?next=https%3A%2F%2Ftok%40h%2F", "/cb?next=[redacted]"],
  ["url.path", "/reset/token%3Dhunter", "/reset/token%3D[redacted]"],
  ["url.fragment", "id_token=hunter2&state=1", "id_token=[redacted]&state=1"],
])("V-259: the attribute %s goes through a whole URL's rules: %s", (key, text, expected) => {
  expect(attribute(key, text)).toEqual({ [key]: expected });
});

test.each([
  ["url.query", "page=2&next=/docs/a%20b"],
  ["url.query", ""],
  ["http.target", "/v1/users?page=2"],
  ["http.route", "/users/:id/token"],
  ["url.path", "/a/b@c/d"],
])("the attribute %s without a credential stays as it is: %s", (key, text) => {
  expect(attribute(key, text)).toEqual({ [key]: text });
});

test.each([
  ["/a/bob%3Ahunter2%40db.internal/x", "/a/[redacted]/x"],
  ["/a/bob%253Ahunter2%2540db.internal/x", "/a/[redacted]/x"],
  ["/a/50%-bob%253Ahunter2%2540db.internal/x", "/a/[redacted]/x"],
  ["/a/bob%3Ahunter2%40db.internal%/x", "/a/[redacted]/x"],
  ["/a/%ff-bob%3Ahunter2%40db.internal/x", "/a/[redacted]/x"],
  ["/a/50%/b%ff", "/a/50%/b%ff"],
  ["/a/100%2525/b%2520c", "/a/100%2525/b%2520c"],
])("a path's segment is read through its percent-encoding: %s", (path, expected) => {
  expect(scrubPathAndQuery(path)).toBe(expected);
});

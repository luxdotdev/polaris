import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText, redactUrls } from "./index.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x2eda_0005n };

const filler = gen.constantFrom("", "ok ", "\n", "(", " x=1 ", "see https://example.com/a ");

// Built in parts so secret scanners don't flag these placeholder fixtures.
const joined = (...parts: ReadonlyArray<string>): string => parts.join("");

const vendorTokens = [
  "xapp-1-A0-123-hunter2",
  joined("whsec", "_hunter2AbCdEfGhIjKlMnOp"),
  joined("SG", ".hunter2AbCdEfGhIjKlMn.", "a1B2".repeat(10)),
  "ya29.hunter2_AbCdEfGhIjKl",
  joined("dop", "_v1_", "a1".repeat(32)),
  joined("pypi", "-AgEIcHlwaS5vcmcCJDU2"),
  joined("lin", "_api_hunter2AbCdEfGhIjKlMnOpQr"),
  joined("AGE-SECRET-KEY", "-1", "QPZRY9X8GF".repeat(6)),
  joined("SK", "0123456789abcdef".repeat(2)),
  joined("vercel", "_blob_rw_hunter2_AbCdEfGhIjKl"),
  joined("sk", "-live-1234567890"),
  joined("sk", "-abcdefghij1234567890"),
  joined("eyJ", "a".repeat(3000), ".eyJzdWIiOiIxIn0.abcDEF123"),
];

// ENG-1643, the older records still open: input, expected output.
const proofs: ReadonlyArray<readonly [string, string, string]> = [
  [
    "V-253",
    '{"url":"https://x/cb?state=1&amp;code=hunter2"}',
    '{"url":"https://x/cb?state=1&amp;code=[redacted]"}',
  ],
  [
    "V-253",
    '{"url":"https://x/cb?a=1&amp;key=hunter2&amp;b=2"}',
    '{"url":"https://x/cb?a=1&amp;key=[redacted]&amp;b=2"}',
  ],
  [
    "V-253",
    '{"url":"https://x/cb?state=1\\\\u0026code=hunter2"}',
    '{"url":"https://x/cb?state=1\\\\u0026code=[redacted]"}',
  ],
  ["V-253", "https://x/cb?a=1&#38;code=hunter2", "https://x/cb?a=1&#38;code=[redacted]"],
  ["V-253", "https://x/cb?a=1&amp;code&#61;hunter2", "https://x/cb?a=1&amp;code&#61;[redacted]"],
  [
    "V-253",
    "{&quot;url&quot;:&quot;https://x/a&quot;,&quot;password&quot;:&quot;hunter2&quot;}",
    "{&quot;url&quot;:&quot;https://x/a&quot;,&quot;password&quot;:[redacted]}",
  ],
  ["V-259", "https://h/reset/token=hunter2/x", "https://h/reset/token=[redacted]/x"],
  ["V-259", "https://x/(password=hunter2)", "https://x/(password=[redacted])"],
  ["V-259", "https://h/a:password=hunter2", "https://h/a:password=[redacted]"],
  ["V-259", "https://x/?next=https://bob:hunter2@host/", "https://x/?next=[redacted]"],
  [
    "V-259",
    "https://x/?next=https%3A%2F%2Fbob%3Ahunter2%40host%2F&b=2",
    "https://x/?next=[redacted]&b=2",
  ],
  ["V-259", "https://bob:123456/hunter2@host/", "https://[redacted]@host/"],
  ...vendorTokens.map((token) => ["V-261", `using ${token} now`, "using [redacted] now"] as const),
  ["V-261", "x_eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF123", "x_[redacted]"],
  ["V-260", "ssh bob:hunter2@host", "ssh bob:[redacted]@host"],
  ["V-260", "ssh -p 22 user:hunter2@host ls", "ssh -p 22 user:[redacted]@host ls"],
  ["V-260", "ssh user:hunter2@host ls", "ssh user:[redacted]@host ls"],
  ["V-260", "connect bob:hunter2@db.internal failed", "connect bob:[redacted]@db.internal failed"],
  ["V-260", "scp 'bob:hunter2@host:/f' .", "scp 'bob:[redacted]@host:/f' ."],
  ["V-260", "mailto:bob:hunter2@host", "mailto:bob:[redacted]@host"],
  [
    "V-260",
    "jdbc:oracle:thin:scott/hunter2@//h:1521/x",
    "jdbc:oracle:thin:scott/[redacted]@//h:1521/x",
  ],
  ["V-260", "sqlplus -S scott/hunter2@db @run.sql", "sqlplus -S scott/[redacted]@db @run.sql"],
  ["V-260", 'sqlplus scott/"hun@ter2"@db', "sqlplus scott/[redacted]@db"],
  ["V-260", "sqlplus scott/hunter2", "sqlplus scott/[redacted]"],
  [
    "V-256",
    '{"value":"hunter2","name":"DB_PASSWORD"}',
    '{"value":[redacted],"name":"DB_PASSWORD"}',
  ],
  [
    "V-256",
    '{"name":"DB_PASSWORD","description":"x","value":"hunter2"}',
    '{"name":"DB_PASSWORD","description":"x","value":[redacted]}',
  ],
  [
    "V-256",
    '{"name":"DB_PASSWORD","tags":["a"],"on":true,"value":"hunter2","n":1}',
    '{"name":"DB_PASSWORD","tags":["a"],"on":true,"value":[redacted],"n":1}',
  ],
  ["V-256", '{"key":"password","val":"hunter2"}', '{"key":"password","val":[redacted]}'],
  ["V-256", '{"k":"password","v":"hunter2"}', '{"k":"password","v":[redacted]}'],
  [
    "V-256",
    '{\\"value\\":\\"hunter2\\",\\"name\\":\\"DB_PASSWORD\\"}',
    '{\\"value\\":[redacted],\\"name\\":\\"DB_PASSWORD\\"}',
  ],
  [
    "V-256",
    "- name: DB_PASSWORD\n  description: the db, main\n  value: hunter2\n- value: y",
    "- name: DB_PASSWORD\n  description: the db, main\n  value: [redacted]\n- value: y",
  ],
  [
    "V-256",
    "- value: hunter2\n  name: DB_PASSWORD\n- value: y",
    "- value: [redacted]\n  name: DB_PASSWORD\n- value: y",
  ],
];

test.each(proofs)("%s: %j keeps only the text around its credential", (_id, input, expected) => {
  expect(redactText(input)).toBe(expected);
});

propTest(
  "redactText removes every ENG-1643 proof in any surrounding text",
  prOptions,
  property(gen.constantFrom(...proofs), filler, filler, ([id, input], pre, post) => {
    // A YAML item starts its line: its fields are told by their column.
    const before = input.startsWith("- ") ? "\n" : pre;
    const once = redactText(`${before}${input}${post}`);

    expect(once, id).not.toMatch(/hunter2|hun@ter2|abcDEF123/);
    expect(redactText(once), `${id} idempotent`).toBe(once);
  })
);

const visible = [
  // V-253, V-259: ordinary URLs, encoded or not.
  '<a href="https://x.test/?a=1&amp;b=2&amp;page=3">',
  "https://host:8080/@scope/pkg",
  "https://x.test/password=docs?page=2",
  "https://bucket.test/dt=2026-01-01/region=eu/part-1",
  "https://x.test/?next=https://host:8080/a@b",
  // V-261: words that only start like a token.
  "sk-learn is a library",
  "pip install sk-learn-contrib and task-sk-1",
  "whsec_ is the prefix, SG.1.2 is a section, lin_api_key is a name",
  // V-260: addresses, images and paths, not logins.
  "to:bob@example.com cc:ann@example.com",
  "connected user:bob@example.com",
  "mailto:bob@example.com?subject=x",
  "ssh deploy@host",
  "scp web:backup@2026.tar .",
  "npm:react@18.2.0",
  "sqlplus /nolog",
  "sqlplus / as sysdba @run.sql",
  "jdbc:oracle:thin:@//h:1521/x",
  // V-256: values under a harmless name, or in another object, item or mapping.
  '{"value":3,"name":"tokens","key":"page"}',
  '{"v":2,"name":"session","at":1}',
  '{"k":"v","value":"keep"}',
  "value: 3 name: token",
  '[{"value":"keep","n":1},{"name":"token"}]',
  '[{"name":"token","n":1},{"name":"x","value":"keep"}]',
  '{"value":"keep","nested":{"name":"token"}}',
  "env:\n  name: password\nother: 1\nvalue: 3",
  "- name: token\n- name: x\n  value: y",
];

propTest(
  "redactText leaves ENG-1643 harmless text unchanged",
  prOptions,
  property(gen.constantFrom(...visible), filler, (input, pre) =>
    expect(redactText(`${pre}${input}`)).toBe(`${pre}${input}`)
  )
);

test.each(visible)("redactText keeps %j", (input) => {
  expect(redactText(input)).toBe(input);
});

test("redactUrls reads encoded separators and nested logins", () => {
  expect(redactUrls("https://x/?a=1&amp;code=hunter2&amp;b=2")).toBe(
    "https://x/?a=1&amp;code=[redacted]&amp;b=2"
  );
  expect(redactUrls("https://x/?next=https%253A%252F%252Fbob%253Ahunter2%2540h")).toBe(
    "https://x/?next=[redacted]"
  );
});

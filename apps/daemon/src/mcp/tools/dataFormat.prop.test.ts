import { expect, test } from "bun:test";
import { DataValueTags } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Redacted, type Schema } from "effect";
import { dataValue, safeDataText } from "./dataFormat.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x5bda_0001n };

const secret = gen
  .array(gen.constantFrom("a", "b", "x", "z", "1", "2", "9", "_", "-"), {
    minLength: 6,
    maxLength: 10,
  })
  .map((cs) => `sec_${cs.join("")}`);

const wsNoise = gen.constantFrom("", " ", "\t", "\n", "\r");

/** Each filler and what safeDataText should make of it. */
const FILLERS: ReadonlyArray<readonly [string, string]> = [
  ["", ""],
  [" ", " "],
  ["ok=", "ok="],
  ["\n", "\\n"],
  ["\t", "\\t"],
  ["\r", "\\r"],
  ["\u0000", ""],
  ["\x1b[31m", ""],
  ["\x1b[0m", ""],
];

const filler = gen.constantFrom(...FILLERS);

const sensitiveKey = gen.constantFrom("password", "PASSWD", "secret", "Token", "api_key");

const safeKey = gen.constantFrom("name", "note", "nested", "items", "meta", "token_count");

/** Each leaf and what dataValue should make of it. */
const LEAVES: ReadonlyArray<readonly [Schema.Json, Schema.Json]> = [
  [null, null],
  [true, true],
  [false, false],
  [0, 0],
  [42, 42],
  ["ok", "ok"],
  ["a\nb\tc", "a\\nb\\tc"],
  ["a\u0000b\u001b[31mc", "abc"],
];

const leafJson = gen.constantFrom<Schema.Json>(...LEAVES.map(([leaf]) => leaf));

const SENSITIVE = new Set(["password", "PASSWD", "secret", "Token", "api_key"]);

const expectedOf = (value: Schema.Json): Schema.Json => {
  const leaf = LEAVES.find(([input]) => input === value);

  if (leaf !== undefined) return leaf[1];

  if (Array.isArray(value)) return value.map(expectedOf);

  // SAFETY: generated trees are leaves, arrays or objects; leaves and arrays returned above.
  return Object.fromEntries(
    Object.entries(value as Record<string, Schema.Json>).map(([k, v]) => [
      k,
      SENSITIVE.has(k) ? "[redacted]" : expectedOf(v),
    ])
  );
};

const cleanJsonValue: ReturnType<typeof gen.recursive<Schema.Json>> = gen.recursive<Schema.Json>(
  leafJson,
  (self) =>
    gen.oneOf(
      leafJson,
      gen.array(self, { minLength: 0, maxLength: 3 }),
      gen
        .array(gen.tuple(gen.oneOf(safeKey, sensitiveKey), self), { minLength: 0, maxLength: 3 })
        .map((entries): Schema.Json => Object.fromEntries(entries))
    ),
  { maxDepth: 3 }
);

propTest(
  "safeDataText scrubs known secrets, strips control/VT sequences, keeps the rest, and is idempotent",
  prOptions,
  property(
    secret,
    wsNoise,
    gen.int({ min: 1, max: 9 }),
    filler,
    filler,
    (s, ws, pos, [pre, preOut], [post, postOut]) => {
      const at = (pos % (s.length - 1)) + 1;
      const raw = `${pre}${s}${post}`;
      const split = `${pre}${s.slice(0, at)}${ws}${s.slice(at)}${post}`;
      const known = [Redacted.make(s)];

      const outRaw = safeDataText(raw, known);
      const outSplit = safeDataText(split, known);

      expect(outRaw, "secret-scrubbed-rest-kept").toBe(`${preOut}[redacted]${postOut}`);

      if (ws === "") expect(outSplit).toBe(`${preOut}[redacted]${postOut}`);
      else {
        expect(outSplit).toStartWith(preOut);
        expect(outSplit).toEndWith(postOut);
        expect(outSplit).not.toContain(s);
      }

      expect(/\p{Cc}/u.test(outSplit), "no-control-chars").toBe(false);
      expect(safeDataText(outRaw, known), "safeDataText-idempotent").toBe(outRaw);
    }
  )
);

propTest(
  "dataValue masks sensitive keys, keeps every other key and value, and is idempotent",
  prOptions,
  property(cleanJsonValue, (value) => {
    const once = dataValue(value);

    expect(once, "sensitive-masked-rest-kept").toEqual(expectedOf(value));
    expect(dataValue(once), "dataValue-idempotent").toEqual(once);
  })
);

propTest(
  "dataValue redacts sensitive keys at any depth in plain objects and Json tags",
  prOptions,
  property(
    sensitiveKey,
    secret,
    gen.int({ min: 0, max: 4 }),
    gen.bool(),
    (k, s, depth, inArray) => {
      const leaf = (value: Schema.Json): Schema.Json => ({
        [k]: value,
        token_count: 7,
        note: "visible",
      });

      let plain: Schema.Json = leaf(s);
      let tagObj: Schema.Json = leaf(inArray ? [1, s] : s);

      for (let i = 0; i < depth; i++) {
        plain = inArray ? [{ wrap: plain }] : { wrap: plain };
        tagObj = { wrap: tagObj };
      }

      const plainOut = JSON.stringify(dataValue(plain));

      const tagOut = JSON.stringify(
        dataValue(DataValueTags.cases.Json.make({ text: JSON.stringify(tagObj) }))
      );

      expect(plainOut.includes(s), "plain-nested-sensitive-redacted").toBe(false);
      expect(tagOut.includes(s), "json-tag-sensitive-redacted").toBe(false);

      for (const out of [plainOut, tagOut]) {
        expect(out.includes("token_count"), "safe-key-kept").toBe(true);
        expect(out.includes("visible"), "safe-value-kept").toBe(true);
      }
    }
  )
);

test("dataFormat-cc-vt-reassembles-known-secret", () => {
  const known = [Redacted.make("hunter2")];

  expect(safeDataText("hunt\u0000er2", known), "cc-split-secret").not.toContain("hunter2");
  expect(safeDataText("hunter\u001b[31m2", known), "vt-split-secret").not.toContain("hunter2");
});

test("dataFormat-cc-vt-dodges-credential-keyword", () => {
  expect(safeDataText("pass\u0000word=hunter2"), "cc-split-keyword").not.toContain("hunter2");
  expect(safeDataText("pass\u001b[31mword=hunter2"), "vt-split-keyword").not.toContain("hunter2");
});

test("dataFormat-object-key-cc-bypasses-sensitive", () => {
  const out = dataValue({ "password\u0000": "hunter2" });

  expect(out, "sanitized-sensitive-key-redacted").toEqual({ password: "[redacted]" });
});

test("dataFormat-clip-not-idempotent", () => {
  const once = dataValue("a".repeat(201));

  expect(once).toBe(`${"a".repeat(200)}…(+1 chars)`);
  expect(dataValue(once), "clipped-string-idempotent").toEqual(once);
});

test("dataFormat-json-tag-non-string-sensitive-leak", () => {
  const arrOut = JSON.stringify(
    dataValue(DataValueTags.cases.Json.make({ text: '{"password":[1,"sec_aaaaaa"]}' }))
  );

  const objOut = JSON.stringify(
    dataValue(DataValueTags.cases.Json.make({ text: '{"password": {"inner": "sec_aaaaaa"}}' }))
  );

  expect(arrOut.includes("sec_aaaaaa"), "json-tag-array-redacted").toBe(false);
  expect(objOut.includes("sec_aaaaaa"), "json-tag-object-redacted").toBe(false);
});

test("dataFormat-key-holding-known-secret-masks-value", () => {
  const known = [Redacted.make("assw")];

  expect(dataValue({ password: "hunter2" }, "", known), "scrubbed-key-still-sensitive").toEqual({
    "p[redacted]ord": "[redacted]",
  });
});

test("dataFormat-credential-names-beyond-five-exact (V-226)", () => {
  const row = {
    access_token: "at_aaaaaa",
    refresh_token: "rt_aaaaaa",
    client_secret: "cs_aaaaaa",
    api_token: "tk_aaaaaa",
    apiKey: "ak_aaaaaa",
    private_key: "pk_aaaaaa",
    password_hash: "ph_aaaaaa",
    pwd: "pw_aaaaaa",
    otp_seed: "os_aaaaaa",
    PassWord: "pw_bbbbbb",
    max_tokens: 7,
    author: "visible",
  };

  expect(dataValue(row)).toEqual({
    ...Object.fromEntries(Object.keys(row).map((key) => [key, "[redacted]"])),
    max_tokens: 7,
    author: "visible",
  });
});

test("dataFormat-compound-credential-columns (V-233)", () => {
  const names = [
    "db_password",
    "api_key_hash",
    "refresh_token_enc",
    "credential",
    "authorization",
    "bearer",
    "X-Api-Key",
  ];

  const row = Object.fromEntries(names.map((name) => [name, `v_${name}`]));

  expect(dataValue({ ...row, password_reset_at: "2026-01-01", token_count: 3 })).toEqual({
    ...Object.fromEntries(names.map((name) => [name, "[redacted]"])),
    password_reset_at: "2026-01-01",
    token_count: 3,
  });
});

test("dataFormat-credential-column-names (V-233)", () => {
  const secretColumns = [
    "tokens",
    "api_keys",
    "authentication_string",
    "secret_key_base",
    "private_key_pem",
    "password_plain",
    "token_plaintext",
    "session_id",
    "hash",
    "recovery_codes",
    "access_key_id",
    "dsn",
  ];

  for (const column of secretColumns)
    expect(dataValue("cell-value-9f8e", column), column).toBe("[redacted]");

  for (const column of ["file_hash", "user_id", "max_tokens", "token_count", "key", "name"])
    expect(dataValue("cell-value-9f8e", column), column).toBe("cell-value-9f8e");
});

test("dataFormat-keys-with-invisible-or-dotted-separators-are-sensitive", () => {
  expect(dataValue({ "pass​word": "a1", "pass.word": "b2", "api.key": "c3", note: "d4" })).toEqual({
    "pass​word": "[redacted]",
    "pass.word": "[redacted]",
    "api.key": "[redacted]",
    note: "d4",
  });
});

test("dataFormat-credential-shapes-in-cell-text (V-271)", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["DB_PASSWORD=hunter2pw", "hunter2pw"],
    ["SMTP_PASSWORD: hunter2pw", "hunter2pw"],
    ["client_secret=cs-live-abcdef123456", "cs-live-abcdef123456"],
    ['{"access_token":"ya29.a0AfH6SMBx","expires":3600}', "ya29.a0AfH6SMBx"],
    ['{"apiKey":"k-live-abcdef123456"}', "k-live-abcdef123456"],
    ["AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY", "wJalrXUtnFEMIK7MDENG"],
    [
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123def456",
      "eyJhbGciOiJIUzI1NiJ9",
    ],
    ["ALTER USER app PASSWORD 'hunter2pw'", "hunter2pw"],
    ["refresh_token=1//0gabcdef", "0gabcdef"],
    ["x-api-key: k-live-abcdef123456", "k-live-abcdef123456"],
  ];

  for (const [cell, credential] of cases) {
    const out = dataValue(cell, "config");

    expect(JSON.stringify(out), cell).not.toContain(credential);
    expect(JSON.stringify(out), cell).toContain("[redacted]");
  }

  expect(dataValue("retries=3 timeout=30s", "config")).toBe("retries=3 timeout=30s");
});

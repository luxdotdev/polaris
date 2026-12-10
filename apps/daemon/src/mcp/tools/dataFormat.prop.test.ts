import { expect, test } from "bun:test";
import { DataValueTags } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Redacted, type Schema } from "effect";
import { dataValue, safeDataText } from "./dataFormat.ts";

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
      expect(outSplit.includes(s), "whitespace-split-secret-not-reassembled").toBe(false);
      expect(/\p{Cc}/u.test(outSplit), "no-control-chars").toBe(false);
      expect(safeDataText(outRaw, known), "safeDataText-idempotent").toBe(outRaw);
    }
  )
);

propTest(
  "dataValue masks sensitive keys, keeps every other key and value, and is idempotent",
  property(cleanJsonValue, (value) => {
    const once = dataValue(value);

    expect(once, "sensitive-masked-rest-kept").toEqual(expectedOf(value));
    expect(dataValue(once), "dataValue-idempotent").toEqual(once);
  })
);

propTest(
  "dataValue redacts sensitive keys at any depth in plain objects and Json tags",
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

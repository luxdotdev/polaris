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

const filler = gen.constantFrom("", " ", "ok=", "\n", "\t", "\r", "\u0000", "\x1b[31m", "\x1b[0m");

const sensitiveKey = gen.constantFrom("password", "PASSWD", "secret", "Token", "api_key");

const safeKey = gen.constantFrom("name", "note", "nested", "items", "meta", "token_count");

const leafJson = gen.constantFrom<Schema.Json>(
  null,
  true,
  false,
  0,
  42,
  "ok",
  "a\nb\tc",
  "a\u0000b\u001b[31mc"
);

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
  "safeDataText scrubs known secrets, strips control/VT sequences, and is idempotent",
  property(
    secret,
    wsNoise,
    gen.int({ min: 1, max: 9 }),
    filler,
    filler,
    (s, ws, pos, pre, post) => {
      const at = (pos % (s.length - 1)) + 1;
      const raw = `${pre}${s}${post}`;
      const split = `${pre}${s.slice(0, at)}${ws}${s.slice(at)}${post}`;
      const known = [Redacted.make(s)];

      const outRaw = safeDataText(raw, known);
      const outSplit = safeDataText(split, known);

      expect(outRaw.includes(s), "known-secret-scrubbed").toBe(false);
      expect(outSplit.includes(s), "whitespace-split-secret-not-reassembled").toBe(false);
      expect(/\p{Cc}/u.test(outRaw), "no-control-chars").toBe(false);
      expect(outRaw.includes("\u001b"), "no-ansi-escape").toBe(false);
      expect(safeDataText(outRaw, known), "safeDataText-idempotent").toBe(outRaw);
    }
  )
);

propTest(
  "dataValue is idempotent on bounded clean-key JSON trees",
  property(cleanJsonValue, secret, (value, s) => {
    const known = [Redacted.make(s)];
    const once = dataValue(value, "", known);
    const twice = dataValue(once, "", known);

    expect(twice, "dataValue-idempotent").toEqual(once);
  })
);

propTest(
  "dataValue redacts sensitive keys at any depth in plain objects and string Json tags",
  property(
    sensitiveKey,
    secret,
    gen.int({ min: 0, max: 4 }),
    gen.bool(),
    (k, s, depth, inArray) => {
      let plain: Schema.Json = { [k]: s };
      let tagObj: Schema.Json = { [k]: s };

      for (let i = 0; i < depth; i++) {
        plain = inArray ? [{ wrap: plain }] : { wrap: plain };
        tagObj = { wrap: tagObj };
      }

      const plainOut = JSON.stringify(dataValue(plain));

      const tagOut = JSON.stringify(
        dataValue(DataValueTags.cases.Json.make({ text: JSON.stringify(tagObj) }))
      );

      expect(plainOut.includes(s), "plain-nested-sensitive-redacted").toBe(false);
      expect(tagOut.includes(s), "json-tag-string-sensitive-redacted").toBe(false);
    }
  )
);

test.failing("known bug: dataFormat-cc-vt-reassembles-known-secret", () => {
  // apps/daemon/src/mcp/tools/dataFormat.ts:38-43 — scrubCredentials runs before VT/\p{Cc} stripping.
  const known = [Redacted.make("hunter2")];

  expect(safeDataText("hunt\u0000er2", known), "cc-split-secret").not.toContain("hunter2");
  expect(safeDataText("hunter\u001b[31m2", known), "vt-split-secret").not.toContain("hunter2");
});

test.failing("known bug: dataFormat-cc-vt-dodges-credential-keyword", () => {
  // apps/daemon/src/mcp/tools/dataFormat.ts:38-43 — Cc/ANSI inside keyword dodges scrubCredentials then vanishes.
  expect(safeDataText("pass\u0000word=hunter2"), "cc-split-keyword").not.toContain("hunter2");
  expect(safeDataText("pass\u001b[31mword=hunter2"), "vt-split-keyword").not.toContain("hunter2");
});

test.failing("known bug: dataFormat-object-key-cc-bypasses-sensitive", () => {
  // apps/daemon/src/mcp/tools/dataFormat.ts:89-91 — sensitive.test checks raw key before safeDataText strips Cc/ANSI.
  const out = dataValue({ "password\u0000": "hunter2" });

  expect(out, "sanitized-sensitive-key-redacted").toEqual({ password: "[redacted]" });
});

test.failing("known bug: dataFormat-clip-not-idempotent", () => {
  // apps/daemon/src/mcp/tools/dataFormat.ts:45-46, 79 — clipped string is >200 chars, so second dataValue clips again.
  const once = dataValue("a".repeat(201));

  expect(dataValue(once), "clipped-string-idempotent").toEqual(once);
});

test.failing("known bug: dataFormat-json-tag-non-string-sensitive-leak", () => {
  // apps/daemon/src/mcp/tools/dataFormat.ts:65-75 — Json tag regex only masks quoted string values.
  const arrOut = JSON.stringify(
    dataValue(DataValueTags.cases.Json.make({ text: '{"password":[1,"sec_aaaaaa"]}' }))
  );

  const objOut = JSON.stringify(
    dataValue(DataValueTags.cases.Json.make({ text: '{"password": {"inner": "sec_aaaaaa"}}' }))
  );

  expect(arrOut.includes("sec_aaaaaa"), "json-tag-array-redacted").toBe(false);
  expect(objOut.includes("sec_aaaaaa"), "json-tag-object-redacted").toBe(false);
});

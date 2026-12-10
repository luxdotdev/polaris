import { expect, test } from "bun:test";
import { SessionId, TurnItem } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Effect, Predicate, Redacted } from "effect";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { REDACTED, sessionSecretFiles, type SessionSecretFiles } from "./sessionFiles.ts";

const SESSION = SessionId.make("s-prop");

// Every run opens a store on disk, so the nightly profile outlasts bun's 5 s default.
const SLOW = { timeout: 120_000 };

const bodyChar = gen.constantFrom("a", "b", "0", "9", "-", "_", "\n", "\t", '"', "\\", "é");

// The prefix keeps the secret out of the item's fixed fields, so "no secret left" is checkable.
const safeSecret = gen
  .array(bodyChar, { minLength: 4, maxLength: 10 })
  .map((chars) => `k_${chars.join("")}`);

const safeSecretList = gen
  .array(safeSecret, { minLength: 1, maxLength: 3 })
  .map((list) => [...new Set(list)].sort((a, b) => b.length - a.length));

const filler = gen.constantFrom("", " ", "ok=", "\n", "\t", '"', "\\", "x: ", "[]");

const makeItem = (output: string, arg: string) =>
  TurnItem.cases.ToolCall.make({
    id: "t1",
    startedAt: null,
    name: "Bash",
    input: { args: [arg] },
    output,
    status: "completed",
  });

const withStore = async <A>(
  secrets: ReadonlyArray<string>,
  body: (files: SessionSecretFiles) => A
): Promise<A> => {
  const dir = newTempDir("session-secrets-prop-");

  try {
    return await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const files = yield* sessionSecretFiles(dir);

          for (const value of secrets) {
            const path = files.reserve(SESSION);
            yield* files.write(SESSION, path, Redacted.make(value));
          }

          return body(files);
        })
      )
    );
  } finally {
    removeTempDir(dir);
  }
};

propTest(
  "redact removes live secrets (raw and JSON-escaped) without throwing and is idempotent",
  SLOW,
  property(safeSecretList, filler, filler, async (secrets, pre, post) => {
    await withStore(secrets, (files) => {
      const combined = secrets.map((s) => `${pre}${s}${post}`).join(" ");
      const item = makeItem(combined, `${pre}${secrets[0]!}${post}`);
      const once = files.redact(item);
      const encoded = JSON.stringify(once);

      for (const s of secrets) {
        expect(encoded.includes(s), "no-raw-secret-in-item").toBe(false);
        expect(encoded.includes(JSON.stringify(s).slice(1, -1)), "no-escaped-secret-in-item").toBe(
          false
        );
      }

      expect(files.redact(once), "redact-idempotent").toEqual(once);

      const textOnce = files.redactText(combined);

      for (const s of secrets) expect(textOnce.includes(s), "no-raw-secret-in-text").toBe(false);
      expect(files.redactText(textOnce), "redactText-idempotent").toBe(textOnce);
    });
  })
);

const hostileChar = gen.constantFrom("a", "c", "e", "s", "r", "t", "[", "]", "\\", "n", '"', ":");

const hostileSecretList = gen
  .array(
    gen.array(hostileChar, { minLength: 6, maxLength: 10 }).map((c: string[]) => c.join("")),
    {
      minLength: 1,
      maxLength: 3,
    }
  )
  .map((list: string[]) => [...new Set(list)]);

propTest(
  "redact never corrupts an item, whatever the secrets overlap, and is idempotent",
  SLOW,
  property(hostileSecretList, filler, async (secrets, pre) => {
    await withStore(secrets, (files) => {
      const text = `${pre}${secrets.join(pre)}${REDACTED}${secrets[0]!}`;
      const once = files.redact(makeItem(text, text));
      const output = JSON.stringify(Predicate.isTagged(once, "ToolCall") ? once.output : "");
      const status = Predicate.isTagged(once, "ToolCall") ? once.status : "";

      expect(status, "status-preserved").toBe("completed");

      for (const s of secrets) {
        const escaped = JSON.stringify(s).slice(1, -1);
        expect(output.includes(escaped), "no-secret-in-output").toBe(false);
      }

      expect(files.redact(once), "redact-idempotent").toEqual(once);
      expect(files.redactText(files.redactText(text)), "text-idempotent").toBe(
        files.redactText(text)
      );
    });
  })
);

propTest(
  "redact preserves items containing no live secret",
  SLOW,
  property(safeSecret, filler, filler, async (secret, pre, post) => {
    await withStore([secret], (files) => {
      const item = makeItem(`${pre}plain-output${post}`, `${pre}arg${post}`);

      expect(files.redact(item), "unchanged-item").toEqual(item);
      expect(files.redactText(`${pre}plain${post}`), "unchanged-text").toBe(`${pre}plain${post}`);
    });
  })
);

test("sessionFiles-json-escape-corruption", async () => {
  await withStore(["naaaaa"], (files) => {
    const item = makeItem("\naaaaa", "ok");
    const redacted = files.redact(item);
    expect(Predicate.isTagged(redacted, "ToolCall") && redacted.output, "valid-output").toBe(
      "\naaaaa"
    );
  });
});

test("sessionFiles-longest-first-ordering", async () => {
  await withStore(["abcdef", "abcdef123456"], (files) => {
    const item = makeItem("abcdef123456", "ok");
    const redacted = files.redact(item);
    const output = Predicate.isTagged(redacted, "ToolCall") ? redacted.output : "";

    expect(output, "item-no-suffix-leak").toBe(REDACTED);
    expect(files.redactText("abcdef123456"), "text-no-suffix-leak").toBe(REDACTED);
  });
});

test("sessionFiles-json-structure-corruption", async () => {
  await withStore(["completed"], (files) => {
    const item = makeItem("completed", "ok");
    const redacted = files.redact(item);
    expect(Predicate.isTagged(redacted, "ToolCall") && redacted.status, "status-preserved").toBe(
      "completed"
    );
  });
});

test("sessionFiles-marker-substring-not-idempotent", async () => {
  await withStore(["secret"], (files) => {
    const item = makeItem("val=secret", "ok");
    const once = files.redact(item);
    expect(files.redact(once), "idempotent-for-marker-substring").toEqual(once);
  });
});

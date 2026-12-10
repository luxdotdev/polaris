import { expect, test } from "bun:test";
import { SessionId, TurnItem } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Effect, Predicate, Redacted } from "effect";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { REDACTED, sessionSecretFiles, type SessionSecretFiles } from "./sessionFiles.ts";

const SESSION = SessionId.make("s-prop");

const bodyChar = gen.constantFrom("a", "b", "0", "9", "-", "_", "\n", "\t", '"', "\\", "é");

// Prefix avoids known bugs (JSON escape collision, schema key collision, "[secret]" overlap).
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

propTest(
  "redact preserves items containing no live secret",
  property(safeSecret, filler, filler, async (secret, pre, post) => {
    await withStore([secret], (files) => {
      const item = makeItem(`${pre}plain-output${post}`, `${pre}arg${post}`);

      expect(files.redact(item), "unchanged-item").toEqual(item);
      expect(files.redactText(`${pre}plain${post}`), "unchanged-text").toBe(`${pre}plain${post}`);
    });
  })
);

test.failing("known bug: sessionFiles-json-escape-corruption", async () => {
  // apps/daemon/src/secrets/sessionFiles.ts:49-53, 189-191 — matching inside \n leaves \[secret].
  await withStore(["naaaaa"], (files) => {
    const item = makeItem("\naaaaa", "ok");
    const redacted = files.redact(item);
    expect(Predicate.isTagged(redacted, "ToolCall") && redacted.output, "valid-output").toBe(
      "\naaaaa"
    );
  });
});

test.failing("known bug: sessionFiles-longest-first-ordering", async () => {
  // apps/daemon/src/secrets/sessionFiles.ts:49-53, 142-145, 198 — short secret replaces prefix of long secret.
  await withStore(["abcdef", "abcdef123456"], (files) => {
    const item = makeItem("abcdef123456", "ok");
    const redacted = files.redact(item);
    const output = Predicate.isTagged(redacted, "ToolCall") ? redacted.output : "";

    expect(output, "item-no-suffix-leak").toBe(REDACTED);
    expect(files.redactText("abcdef123456"), "text-no-suffix-leak").toBe(REDACTED);
  });
});

test.failing("known bug: sessionFiles-json-structure-corruption", async () => {
  // apps/daemon/src/secrets/sessionFiles.ts:49-53, 188-191 — secret matching TurnItem enum/key breaks decodeItem.
  await withStore(["completed"], (files) => {
    const item = makeItem("completed", "ok");
    const redacted = files.redact(item);
    expect(Predicate.isTagged(redacted, "ToolCall") && redacted.status, "status-preserved").toBe(
      "completed"
    );
  });
});

test.failing("known bug: sessionFiles-marker-substring-not-idempotent", async () => {
  // apps/daemon/src/secrets/sessionFiles.ts:23, 49-53, 198 — secret "secret" is a substring of "[secret]".
  await withStore(["secret"], (files) => {
    const item = makeItem("val=secret", "ok");
    const once = files.redact(item);
    expect(files.redact(once), "idempotent-for-marker-substring").toEqual(once);
  });
});

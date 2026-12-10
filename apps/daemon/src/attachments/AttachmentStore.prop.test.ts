import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Effect } from "effect";
import { AttachmentStore } from "../services.ts";
import { AttachmentStoreLive, safeFileName } from "./AttachmentStore.ts";

const isWellFormedUtf16 = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);

    if (code >= 0xd800 && code <= 0xdbff) {
      const next = s.charCodeAt(i + 1);

      if (next < 0xdc00 || next > 0xdfff) return false;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }

  return true;
};

const nameToken = gen.constantFrom(
  "a",
  " ",
  ".",
  "/",
  "\\",
  ":",
  "*",
  "?",
  "\u0000",
  "😀",
  ".txt",
  ".png",
  "x".repeat(31),
  "😀".repeat(25),
  " ".repeat(31)
);

const longName = gen
  .tuple(
    gen.int({ min: 0, max: 3 }),
    gen.constantFrom("a", "😀", " "),
    gen.int({ min: 55, max: 130 }),
    gen.constantFrom("", "b", ".txt", ".png", ".jpeg")
  )
  .map(([lead, fill, count, ext]) => `${"a".repeat(lead)}${fill.repeat(count)}${ext}`);

const fileName = gen.oneOf(
  gen.array(nameToken, { maxLength: 12 }).map((parts) => parts.join("")),
  longName
);

const shortName = gen
  .array(gen.constantFrom("a", " ", ".", "/", "\\", ":", "*", "?", "\u0000", "😀", ".txt"), {
    maxLength: 20,
  })
  .map((parts) => parts.join(""));

const safeId = gen
  .array(gen.constantFrom("a", "b", "0", "_", "-"), { minLength: 1, maxLength: 4 })
  .map((cs) => cs.join(""));

const ws = WorkspaceId.make("ws-prop");

const emptyBytes = new Uint8Array(0);

const stagePair = (rawA: string, rawB: string) => {
  const dir = mkdtempSync(join(tmpdir(), "polaris-attach-prop-"));

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* AttachmentStore;

        const first = yield* store.stage({
          sessionId: SessionId.make(rawA),
          workspaceId: ws,
          name: "a.txt",
          mimeType: "text/plain",
          bytes: emptyBytes,
        });

        const second = yield* store.stage({
          sessionId: SessionId.make(rawB),
          workspaceId: ws,
          name: "b.txt",
          mimeType: "text/plain",
          bytes: emptyBytes,
        });

        return [first, second] as const;
      }).pipe(
        Effect.provide(
          AttachmentStoreLive({
            root: join(dir, "staging"),
            settingsPath: join(dir, "attachment-settings.json"),
          })
        )
      )
    )
  ).finally(() => rmSync(dir, { recursive: true, force: true }));
};

const hasUnsafeChar = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);

    if (code < 0x20 || code === 0x7f || '/\\:*?"<>|'.includes(s[i]!)) return true;
  }

  return false;
};

propTest(
  "safeFileName returns a non-empty, bounded, path-safe file name",
  property(fileName, (name) => {
    const out = safeFileName(name);

    expect(out.length > 0 && out.length <= 120, "bounded-length").toBe(true);
    expect(hasUnsafeChar(out), "no-unsafe-chars").toBe(false);
    expect(out.startsWith("."), "no-leading-dot").toBe(false);
  })
);

propTest(
  "safeFileName is idempotent and valid UTF-16 when not truncated",
  property(shortName, (name) => {
    const out = safeFileName(name);

    expect(isWellFormedUtf16(out), "valid-utf16").toBe(true);
    expect(safeFileName(out), "idempotent").toBe(out);
  })
);

propTest(
  "distinct safe-alphabet session ids stage into distinct owner folders",
  property(safeId, safeId, async (rawA, rawB) => {
    if (rawA === rawB) return;

    const [a, b] = await stagePair(rawA, rawB);

    expect(dirname(dirname(a.hostPath)), "distinct-session-folders").not.toBe(
      dirname(dirname(b.hostPath))
    );
  })
);

test.failing("known bug: safe-file-name-splits-surrogate-pair", () => {
  // AttachmentStore.ts:133 slices by UTF-16 code units, splitting a surrogate pair at index 115.
  const out = safeFileName(`a${"😀".repeat(58)}.txt`);

  expect(isWellFormedUtf16(out), "valid-utf16").toBe(true);
});

test.failing("known bug: safe-file-name-trailing-space-not-idempotent", () => {
  // AttachmentStore.ts:133 truncates after .trim(), leaving trailing spaces that a second call trims.
  const out = safeFileName(`a${" ".repeat(119)}b`);

  expect(safeFileName(out), "idempotent").toBe(out);
});

test.failing("known bug: segment-collides-distinct-ids", async () => {
  // AttachmentStore.ts:141 maps both ":" and "_" to "_", putting distinct sessions in one folder.
  const [a, b] = await stagePair("a:b", "a_b");

  expect(dirname(dirname(a.hostPath)), "distinct-session-folders").not.toBe(
    dirname(dirname(b.hostPath))
  );
});

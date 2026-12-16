import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Context, Effect, Exit, Layer, Scope } from "effect";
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
  "\u007f",
  "😀",
  ".txt",
  ".png",
  "x".repeat(31),
  "😀".repeat(25),
  " ".repeat(31)
);

/** The longest extension a truncation keeps (16 code units, dot included), and one past it. */
const EXT_16 = `.${"e".repeat(15)}`;

const EXT_17 = `.${"e".repeat(16)}`;

const longName = gen
  .tuple(
    gen.int({ min: 0, max: 3 }),
    gen.constantFrom("a", "😀", " "),
    gen.int({ min: 55, max: 130 }),
    gen.constantFrom("", "b", ".txt", ".png", ".jpeg", EXT_16, EXT_17)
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

const sessionIdText = gen
  .array(gen.constantFrom("a", "b", "0", "_", "-", ":", ".", "%", "😀"), {
    minLength: 1,
    maxLength: 4,
  })
  .map((cs) => cs.join(""));

const ws = WorkspaceId.make("ws-prop");

const emptyBytes = new Uint8Array(0);

const shared = {
  dir: mkdtempSync(join(tmpdir(), "polaris-attach-prop-")),
  scope: Effect.runSync(Scope.make()),
};

// One store for every case: building its layer per case is too slow for the nightly run count.
const store = await Effect.runPromise(
  Layer.buildWithScope(
    AttachmentStoreLive({
      root: join(shared.dir, "staging"),
      settingsPath: join(shared.dir, "attachment-settings.json"),
    }),
    shared.scope
  )
).then((context) => Context.get(context, AttachmentStore));

afterAll(async () => {
  await Effect.runPromise(Scope.close(shared.scope, Exit.void));
  rmSync(shared.dir, { recursive: true, force: true });
});

const stageAs = (sessionId: string) =>
  store.stage({
    sessionId: SessionId.make(sessionId),
    workspaceId: ws,
    name: "a.txt",
    mimeType: "text/plain",
    bytes: emptyBytes,
  });

const stagePair = (rawA: string, rawB: string) =>
  Effect.runPromise(Effect.all([stageAs(rawA), stageAs(rawB)]));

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
  "distinct session ids stage into distinct owner folders",
  // It writes to disk per case; the nightly profile runs 1000 cases.
  { timeout: 60_000 },
  property(sessionIdText, sessionIdText, async (rawA, rawB) => {
    if (rawA === rawB) return;

    const [a, b] = await stagePair(rawA, rawB);

    expect(dirname(dirname(a.hostPath)), "distinct-session-folders").not.toBe(
      dirname(dirname(b.hostPath))
    );
  })
);

test("safeFileName truncates by code point, never splitting a surrogate pair (ENG-1467)", () => {
  const out = safeFileName(`a${"😀".repeat(58)}.txt`);

  expect(isWellFormedUtf16(out), "valid-utf16").toBe(true);
});

test("safeFileName trims spaces a truncation leaves at the end (ENG-1467)", () => {
  const out = safeFileName(`a${" ".repeat(119)}b`);

  expect(safeFileName(out), "idempotent").toBe(out);
});

test("ids that differ only in ':' and '_' stage into distinct folders (ENG-1467)", async () => {
  const [a, b] = await stagePair("a:b", "a_b");

  expect(dirname(dirname(a.hostPath)), "distinct-session-folders").not.toBe(
    dirname(dirname(b.hostPath))
  );
});

test.each([
  [EXT_16, true],
  [EXT_17, false],
])("a truncated name keeps a %s extension: %p", (ext, kept) => {
  const out = safeFileName(`${"n".repeat(200)}${ext}`);

  expect([out.length, out.endsWith(ext)]).toEqual([120, kept]);
});

test("safeFileName replaces DEL", () => {
  expect(safeFileName("a\u007fb.txt")).toBe("a_b.txt");
});

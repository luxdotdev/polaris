import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { SECRET_MAX_BYTES, SessionId, TurnItem } from "@polaris/protocol";
import { Effect, Predicate, Redacted, type Scope } from "effect";
import { callHeading, framedCallTexts, outputTexts } from "../cli/mcpGateway/callFrames.ts";
import { waitUntil } from "../engine/testing.ts";
import { tempDir } from "../platform/tempDir.testing.ts";
import { expectPrivate } from "./privacy.testing.ts";
import type { Json } from "./redaction.ts";
import { sessionSecretFiles } from "./sessionFiles.ts";

const S = SessionId.make("s1");

const VALUE = "tskey-auth-abc123";

const command = (output: string, input: { readonly args: ReadonlyArray<string> } | null = null) =>
  TurnItem.cases.ToolCall.make({
    id: "t1",
    startedAt: null,
    name: "Bash",
    input,
    output,
    status: "completed",
  });

const outputOf = (item: TurnItem) => (Predicate.isTagged(item, "ToolCall") ? item.output : null);

const run = <A, E>(program: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program));

const root = () => tempDir("session-secrets-");

test("a secret is written owner-only, in an owner-only directory", async () => {
  const dir = root();

  const path = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      const path = files.reserve(S);
      yield* files.write(S, path, Redacted.make(VALUE));

      return path;
    })
  );

  expect(readFileSync(path, "utf8")).toBe(VALUE);
  expectPrivate(path, "file");
  expectPrivate(dirname(path), "directory");
  expectPrivate(dir, "directory");
});

test("a secret is deleted when its time is up", async () => {
  const dir = root();

  const path = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir, { ttlMs: 20 });
      const path = files.reserve(S);
      yield* files.write(S, path, Redacted.make(VALUE));
      yield* waitUntil(() => !existsSync(path), undefined, "the secret to be deleted");

      return path;
    })
  );

  expect(existsSync(path)).toBe(false);
});

test("on start, an expired secret is deleted and a live one is kept and still redacted", async () => {
  const dir = root();
  const segment = Buffer.from(S).toString("hex");
  mkdirSync(join(dir, segment), { recursive: true, mode: 0o700 });
  const expired = join(dir, segment, "0".repeat(32));
  const live = join(dir, segment, "1".repeat(32));
  writeFileSync(expired, "expired-value", { mode: 0o600 });
  writeFileSync(live, VALUE, { mode: 0o600 });
  const dayAgo = (Date.now() - 25 * 60 * 60 * 1000) / 1000;
  utimesSync(expired, dayAgo, dayAgo);

  const redacted = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);

      return outputOf(files.redact(command(`token=${VALUE}`)));
    })
  );

  expect(existsSync(expired)).toBe(false);
  expect(existsSync(live)).toBe(true);
  expect(redacted).toBe("token=[secret]");
});

test("redaction replaces a live secret anywhere in any session's item", async () => {
  const dir = root();

  const [own, other] = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      yield* files.write(S, files.reserve(S), Redacted.make(VALUE));
      const item = command(`key ${VALUE}\n`, { args: [VALUE, `"${VALUE}"`] });

      return [files.redact(item), files.redactText(`echo ${VALUE}`)] as const;
    })
  );

  expect(own).toEqual(command("key [secret]\n", { args: ["[secret]", '"[secret]"'] }));
  // Another session's agent could read the file too, so its output is redacted as well.
  expect(other).toBe("echo [secret]");
});

const TOOLS = ["polaris.subagent", "polaris.status"];

/** A gateway `call` of both tools, as the gateway frames its result. */
const gatewayCall = (report: string, sibling: string) =>
  TurnItem.cases.ToolCall.make({
    id: "t1",
    startedAt: null,
    name: "mcp_polaris_call",
    input: { calls: TOOLS.map((tool) => ({ tool, arguments: {} })) },
    output: [
      callHeading(0, TOOLS[0]!, true, [report.length]),
      report,
      callHeading(1, TOOLS[1]!, true, [sibling.length]),
      sibling,
    ].map((text) => ({ type: "text", text })),
    status: "completed",
  });

const framesOf = (item: TurnItem) =>
  // SAFETY: gatewayCall's output is the JSON array built above.
  framedCallTexts(TOOLS, outputTexts(outputOf(item) as ReadonlyArray<{ text: string }>));

test("a gateway call keeps its frames when a secret is redacted in one result (ENG-1436)", async () => {
  const report = "Finished: neon.\nForeground answer";

  const [shortened, clashing] = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(root());
      yield* files.write(S, files.reserve(S), Redacted.make(VALUE));
      const first = files.redact(gatewayCall(report, `key ${VALUE}`));
      // A length the redactor would itself rewrite can't be kept: the plain redaction stands.
      yield* files.write(S, files.reserve(S), Redacted.make("12"));

      return [first, files.redact(gatewayCall(report, `key ${VALUE}`))] as const;
    })
  );

  expect(framesOf(shortened)).toEqual([[report], ["key [secret]"]]);
  expect(JSON.stringify(clashing)).not.toContain(VALUE);
  expect(JSON.stringify(clashing)).not.toContain("[12]");
});

test("forgetting a session deletes its secrets and stops redacting them", async () => {
  const dir = root();

  const [path, after] = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      const path = files.reserve(S);
      yield* files.write(S, path, Redacted.make(VALUE));
      yield* files.forget(S);

      return [path, outputOf(files.redact(command(VALUE)))] as const;
    })
  );

  expect(existsSync(path)).toBe(false);
  expect(after).toBe(VALUE);
});

test("a session id can't reach outside the store", async () => {
  const parent = root();
  const dir = join(parent, "store");
  const outside = join(parent, "keep");
  mkdirSync(outside);
  writeFileSync(join(outside, "file"), "kept");
  const hostile = SessionId.make("../keep");

  const path = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      const path = files.reserve(hostile);
      yield* files.write(hostile, path, Redacted.make(VALUE));
      yield* files.forget(hostile);

      return path;
    })
  );

  expect(dirname(dirname(path))).toBe(dir);
  expect(readFileSync(join(outside, "file"), "utf8")).toBe("kept");
});

test("a secret split across streamed deltas never reaches a Client (V-227)", async () => {
  const dir = root();
  const stream = [S, "turn-1", "item-1", "output", ""];

  const sent = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      yield* files.write(S, files.reserve(S), Redacted.make(VALUE));
      const chunks = ["out: tskey-au", "th-ab", `c123 and tsk`, "ip\n"];

      return chunks.map((chunk) => files.deltas.push(stream, chunk));
    })
  );

  expect(sent.join("")).toBe("out: [secret] and tskip\n");
  // Text that can't begin the secret is sent at once.
  expect(sent[0]).toBe("out: ");
});

test("a held delta tail is dropped when its stream ends", async () => {
  const dir = root();
  const stream = [S, "turn-1", "item-1", "text", ""];

  const sent = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      yield* files.write(S, files.reserve(S), Redacted.make(VALUE));
      const first = files.deltas.push(stream, "say tskey");
      files.deltas.end([S, "turn-1"]);

      return [first, files.deltas.push(stream, "-auth-abc123\n")];
    })
  );

  expect(sent).toEqual(["say ", "-auth-abc123\n"]);
});

test("a secret holding a quote or backslash is redacted in JSON text inside a field (V-229)", async () => {
  const dir = root();
  const secret = 'p"a\\ss-9f8e7d';

  const output = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      yield* files.write(S, files.reserve(S), Redacted.make(secret));
      const nested = JSON.stringify({ stdout: secret });

      return outputOf(files.redact(command(`${nested} ${JSON.stringify(nested)}`)));
    })
  );

  expect(output).toBe('{"stdout":"[secret]"} "{\\"stdout\\":\\"[secret]\\"}"');
});

test("an encoded secret is redacted in Turn text and items, as the Send Log masks it (V-231)", async () => {
  const dir = root();
  const secret = "long-secret/value";
  const b64 = Buffer.from(secret).toString("base64");

  const encoded = [
    b64,
    Buffer.from(secret).toString("base64url"),
    Buffer.from(`user:${secret}`).toString("base64"),
    "long-secret%2Fval%75e",
    encodeURIComponent(encodeURIComponent(secret)),
    "long\\u002dsecret\\/value",
    "long&#45;secret&#x2f;value",
  ];

  const [text, item, streamed] = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      yield* files.write(S, files.reserve(S), Redacted.make(secret));
      const stream = [S, "turn-1", "item-1", "output", ""];

      const deltas = [`x ${b64.slice(0, 9)}`, `${b64.slice(9)} y.\n`].map((chunk) =>
        files.deltas.push(stream, chunk)
      );

      return [
        encoded.map((form) => files.redactText(`out ${form} end`)),
        outputOf(files.redact(command(encoded.join(" ")))),
        deltas.join(""),
      ] as const;
    })
  );

  expect(text).toEqual(encoded.map(() => "out [secret] end"));
  expect(item).toBe(encoded.map(() => "[secret]").join(" "));
  expect(streamed).toBe("x [secret] y.\n");
});

test("a short secret is redacted as a whole token, raw or encoded, and not inside words (V-230)", async () => {
  const dir = root();

  const [texts, item] = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      yield* files.write(S, files.reserve(S), Redacted.make("12345"));

      const texts = [
        "pin=12345",
        "12345",
        '{"pin":"12345"}',
        "pin=%31%32345",
        "MTIzNDU=",
        "v123456 a12345",
      ];

      return [
        texts.map(files.redactText),
        outputOf(files.redact(command("PIN: 12345\n"))),
      ] as const;
    })
  );

  expect(texts).toEqual([
    "pin=[secret]",
    "[secret]",
    '{"pin":"[secret]"}',
    "pin=[secret]",
    "[secret]",
    "v123456 a12345",
  ]);
  expect(item).toBe("PIN: [secret]\n");
});

/** Polls until `done` holds. */
const until = (done: () => boolean) =>
  Effect.gen(function* () {
    while (!done()) yield* Effect.sleep("10 millis");
  });

const posixWritable = process.platform !== "win32" && process.getuid?.() !== 0;

test.skipIf(!posixWritable)(
  "a secret whose file can't be deleted stays redacted until a retry deletes it (V-237)",
  async () => {
    const dir = root();

    const [stuck, held, gone, after] = await run(
      Effect.gen(function* () {
        const files = yield* sessionSecretFiles(dir, { retryMs: 20 });
        const path = files.reserve(S);
        yield* files.write(S, path, Redacted.make(VALUE));
        chmodSync(dirname(path), 0o500);
        yield* files.discard(path);
        const stuck = existsSync(path);
        const held = files.redactText(VALUE);
        chmodSync(dirname(path), 0o700);
        yield* until(() => files.redactText(VALUE) === VALUE);

        return [stuck, held, existsSync(path), files.redactText(VALUE)] as const;
      })
    );

    expect([stuck, held, gone, after]).toEqual([true, "[secret]", false, VALUE]);
  }
);

test.skipIf(!posixWritable)(
  "a forgotten session whose directory can't be deleted stays redacted until it is (V-237)",
  async () => {
    const dir = root();

    const [held, gone, after] = await run(
      Effect.gen(function* () {
        const files = yield* sessionSecretFiles(dir, { retryMs: 20 });
        const path = files.reserve(S);
        yield* files.write(S, path, Redacted.make(VALUE));
        chmodSync(dir, 0o500);
        yield* files.forget(S);
        const held = files.redactText(VALUE);
        chmodSync(dir, 0o700);
        yield* until(() => files.redactText(VALUE) === VALUE);

        return [held, existsSync(path), files.redactText(VALUE)] as const;
      })
    );

    expect([held, gone, after]).toEqual(["[secret]", false, VALUE]);
  }
);

test.skipIf(!posixWritable)(
  "on start, an expired secret that can't be deleted is still redacted (V-237)",
  async () => {
    const dir = root();
    const segment = join(dir, Buffer.from(S).toString("hex"));
    mkdirSync(segment, { recursive: true });
    writeFileSync(join(segment, "0".repeat(32)), VALUE, { mode: 0o600 });
    const dayAgo = (Date.now() - 25 * 60 * 60 * 1000) / 1000;
    utimesSync(join(segment, "0".repeat(32)), dayAgo, dayAgo);
    chmodSync(segment, 0o500);

    // Start-up returns after the first delete failed, with the retry armed.
    const [stuck, held] = await run(
      Effect.gen(function* () {
        const files = yield* sessionSecretFiles(dir, { retryMs: 60_000 });

        return [existsSync(join(segment, "0".repeat(32))), files.redactText(VALUE)] as const;
      })
    );

    chmodSync(segment, 0o700);
    expect([stuck, held]).toEqual([true, "[secret]"]);
  }
);

test("live secrets that join to the same text still get their own redaction", async () => {
  const dir = root();

  const redacted = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      const joined = files.reserve(S);
      yield* files.write(S, joined, Redacted.make("left-secret\u0000right-secret"));
      files.redactText("warm");
      yield* files.discard(joined);
      yield* files.write(S, files.reserve(S), Redacted.make("left-secret"));
      yield* files.write(S, files.reserve(S), Redacted.make("right-secret"));

      return files.redactText("left-secret right-secret");
    })
  );

  expect(redacted).toBe("[secret] [secret]");
});

/** Files under a session's directory, private as the store makes them. */
const plant = (dir: string, files: Readonly<Record<string, string>>) => {
  const session = join(dir, Buffer.from("s9").toString("hex"));
  mkdirSync(session, { recursive: true, mode: 0o700 });

  for (const [name, content] of Object.entries(files))
    writeFileSync(join(session, name), content, { mode: 0o600 });

  return session;
};

const sweepThenRedact = (dir: string, text: string) =>
  run(Effect.map(sessionSecretFiles(dir), (files) => files.redactText(text)));

test("on start, a planted link is removed and nothing behind it is read or deleted (V-273)", async () => {
  const parent = root();
  const dir = join(parent, "store");
  const victim = join(parent, "victim");
  mkdirSync(join(victim, "sub"), { recursive: true });
  writeFileSync(join(victim, "sub", "deep.txt"), "deep");
  const notes = join(victim, "0".repeat(32));
  writeFileSync(notes, "broken");
  const old = (Date.now() - 72 * 60 * 60 * 1000) / 1000;
  const session = plant(dir, {});
  const kind = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(victim, join(dir, "61"), kind);
  symlinkSync(join(victim, "sub"), join(session, "1".repeat(32)), kind);

  expect(await sweepThenRedact(dir, "the build is broken")).toBe("the build is broken");
  utimesSync(notes, old, old);
  await sweepThenRedact(dir, "");

  expect(readFileSync(notes, "utf8")).toBe("broken");
  expect(readFileSync(join(victim, "sub", "deep.txt"), "utf8")).toBe("deep");
  expect(readdirSync(dir).sort()).toEqual([Buffer.from("s9").toString("hex"), "index.json"]);
  expect(readdirSync(session)).toEqual([]);
});

test("on start, only a file the store could have written becomes a live secret (V-273)", async () => {
  const dir = root();

  const session = plant(dir, {
    planted: "error-word",
    [`${"2".repeat(32)}.txt`]: "error-word",
    ["3".repeat(32)]: `error-word${"x".repeat(SECRET_MAX_BYTES)}`,
    ["4".repeat(32)]: VALUE,
  });

  mkdirSync(join(session, "folder"));
  writeFileSync(join(session, "folder", "kept.txt"), "kept");

  expect(await sweepThenRedact(dir, `an error-word, ${VALUE}`)).toBe("an error-word, [secret]");
  expect(readFileSync(join(session, "folder", "kept.txt"), "utf8")).toBe("kept");
});

test("on start, a file dated in the future lives no longer than a new secret (V-273)", async () => {
  const dir = root();
  const session = plant(dir, { ["5".repeat(32)]: VALUE });
  const ahead = Date.now() / 1000 + 365 * 24 * 60 * 60;
  utimesSync(join(session, "5".repeat(32)), ahead, ahead);

  await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir, { ttlMs: 20 });
      yield* waitUntil(() => files.redactText(VALUE) === VALUE, undefined, "the secret to expire");
    })
  );

  expect(readdirSync(session)).toEqual([]);
});

test("a numeric secret passed or returned as a JSON number is redacted (V-281)", async () => {
  const item = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(root());
      yield* files.write(S, files.reserve(S), Redacted.make("48219377"));

      return files.redact(
        TurnItem.cases.ToolCall.make({
          id: "t1",
          startedAt: null,
          name: "pay",
          input: { code: 48219377, retries: 3, on: true },
          output: { ok: true, echoed: [48219377, 7], amount: 48219377.5, less: -48219377 },
          status: "completed",
        })
      );
    })
  );

  expect(item).toMatchObject({
    input: { code: "[secret]", retries: 3, on: true },
    output: { ok: true, echoed: ["[secret]", 7], amount: "[secret].5", less: "-[secret]" },
  });
});

test("on start, a temporary file a crash left behind is deleted, on every platform (V-273)", async () => {
  const dir = root();
  const name = "6".repeat(32);
  const session = plant(dir, { [`${name}.tmp`]: VALUE, [`${name}.0123456789abcdef`]: VALUE });

  await sweepThenRedact(dir, "");

  expect(readdirSync(session)).toEqual([]);
});

/** Starts the store at `dir`, keeps `value` in it for session s9, and stops. */
const keep = (dir: string, value: string) =>
  run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      const id = SessionId.make("s9");
      const path = files.reserve(id);
      yield* files.write(id, path, Redacted.make(value));

      return path;
    })
  );

test("on start, only the files this store wrote are live again, not one that is named alike (V-273)", async () => {
  const dir = root();
  const path = await keep(dir, VALUE);

  const session = plant(dir, {
    ["d".repeat(32)]: "error",
    [`${"e".repeat(32)}.tmp`]: "function",
  });

  for (let start = 0; start < 2; start++)
    expect(await sweepThenRedact(dir, `an error in function ${VALUE}`)).toBe(
      "an error in function [secret]"
    );

  // What it didn't write it leaves alone, as anything else put there.
  expect(readdirSync(session).sort()).toEqual(
    [basename(path), "d".repeat(32), `${"e".repeat(32)}.tmp`].sort()
  );
});

test("on start, a secret file whose content was replaced is deleted, not made live (V-273)", async () => {
  const dir = root();
  const path = await keep(dir, VALUE);
  writeFileSync(path, "error");

  expect(await sweepThenRedact(dir, "an error")).toBe("an error");
  expect(existsSync(path)).toBe(false);
});

test("on start, what a crash left of a secret being written is deleted (V-273)", async () => {
  for (const suffix of [".tmp", ".0123456789abcdef"]) {
    const dir = root();
    const path = await keep(dir, VALUE);
    renameSync(path, `${path}${suffix}`);
    writeFileSync(join(dir, `index.json${suffix}`), "half");

    await sweepThenRedact(dir, "");

    expect(readdirSync(dirname(path))).toEqual([]);
    expect(readdirSync(dir)).not.toContain(`index.json${suffix}`);
  }
});

test("a secret is listed before its file exists, so an unfinished write is known (V-273)", async () => {
  const dir = root();

  const path = await run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(dir);
      const path = files.reserve(S);
      // Something in the way of the file: the write can't finish.
      mkdirSync(join(path, "taken"), { recursive: true });
      yield* files.write(S, path, Redacted.make(VALUE)).pipe(Effect.flip);

      return path;
    })
  );

  expect(readFileSync(join(dir, "index.json"), "utf8")).toContain(basename(path));
});

test("the files of a store without an index are taken over once, and stay live after (V-273)", async () => {
  const dir = root();
  plant(dir, { ["1".repeat(32)]: VALUE });
  expect(await sweepThenRedact(dir, VALUE)).toBe("[secret]");
  plant(dir, { ["2".repeat(32)]: "error" });

  expect(await sweepThenRedact(dir, `an error, ${VALUE}`)).toBe("an error, [secret]");
});

test("a store that starts empty takes over nothing later (V-273)", async () => {
  const dir = join(root(), "store");
  await sweepThenRedact(dir, "");
  plant(dir, { ["1".repeat(32)]: "error" });

  expect(await sweepThenRedact(dir, "an error")).toBe("an error");
});

test.skipIf(process.platform === "win32")(
  "a file others may read isn't one the store made, with or without an index (V-273)",
  async () => {
    const dir = root();
    const session = plant(dir, {});
    writeFileSync(join(session, "d".repeat(32)), "error", { mode: 0o644 });

    expect(await sweepThenRedact(dir, "an error")).toBe("an error");
  }
);

test("the index lists a secret only while its file exists, and never its value (V-273)", async () => {
  const dir = root();
  const index = () => readFileSync(join(dir, "index.json"), "utf8");
  const path = await keep(dir, VALUE);
  expect(index()).toContain(basename(path));
  expect(index()).not.toContain(VALUE);
  expectPrivate(join(dir, "index.json"), "file");

  await run(Effect.flatMap(sessionSecretFiles(dir), (files) => files.discard(path)));
  expect(index()).not.toContain(basename(path));

  const other = await keep(dir, VALUE);
  await run(Effect.flatMap(sessionSecretFiles(dir), (files) => files.forget(SessionId.make("s9"))));
  expect(index()).not.toContain(basename(other));
});

const BYTES = [...Buffer.from(VALUE)];

/** `items` as redacted while VALUE is live. */
const redactedItems = (items: ReadonlyArray<TurnItem>) =>
  run(
    Effect.gen(function* () {
      const files = yield* sessionSecretFiles(root());
      yield* files.write(S, files.reserve(S), Redacted.make(VALUE));

      return items.map(files.redact);
    })
  );

test("a tool call keeps its id, name and input however its output spreads a secret's bytes (ENG-1806)", async () => {
  const call = (output: Json) =>
    TurnItem.cases.ToolCall.make({
      id: "a1b2c3d4",
      startedAt: "2026-12-25T00:00:00.000Z",
      name: "add",
      title: "cafe",
      input: { ref: "deadbeef", count: 5, page: "12" },
      output,
      status: "completed",
    });

  const outputs: ReadonlyArray<Json> = [
    BYTES.map((b) => ({ b })),
    [BYTES.slice(0, 9), BYTES.slice(9)],
    BYTES.map((b) => ({ b: b.toString(16) })),
    BYTES.map((b, at) => ({ b: at % 2 === 0 ? b : String(b) })),
  ];

  for (const [at, item] of (await redactedItems(outputs.map(call))).entries()) {
    const { output: _, ...kept } = call(null);
    const { output, ...rest } = TurnItem.guards.ToolCall(item) ? item : call(null);

    expect(rest, `output ${at}`).toEqual(kept);
    expect(JSON.stringify(output), `output ${at}`).toContain("[secret]");
    expect(JSON.stringify(output), `output ${at}`).not.toMatch(/\d/);
  }
});

test("an item's id that holds a secret itself is redacted (ENG-1806)", async () => {
  const [item] = await redactedItems([
    TurnItem.cases.AssistantMessage.make({ id: `m-${VALUE}`, startedAt: null, text: "ok" }),
  ]);

  expect(item).toMatchObject({ id: "m-[secret]", text: "ok" });
});

test("a background command keeps the ids that link it to its task (ENG-1806)", async () => {
  const command = TurnItem.cases.CommandExecution.make({
    id: "c0ffee",
    startedAt: null,
    command: "ls",
    cwd: "/x",
    output: BYTES.join(" "),
    exitCode: 0,
    status: "running",
    backgroundTaskId: "b0b0",
  });

  expect(await redactedItems([command])).toEqual([{ ...command, output: "[secret]" }]);
});

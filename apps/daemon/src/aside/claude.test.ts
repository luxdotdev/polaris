import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { Effect, Fiber, Result, Schema } from "effect";
import { npmFake } from "../harness/testing/shellFake.ts";
import { isRunning } from "../platform/processes.ts";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";
import { claudeAside } from "./claude.ts";

const roots: Array<string> = [];

// Windows holds the fake's node.exe for a moment after the stream ends.
afterEach(async () => {
  for (const root of roots.splice(0)) await removeTempDirSettled(root);
});

const fake = (source: string) => {
  const root = newTempDir("pi-aside-claude-");
  roots.push(root);

  return { root, binary: npmFake(root, "claude", source) };
};

const job = {
  instructions: "Answer briefly.",
  prompt: "What is it doing?",
  model: "m",
  effort: null,
};

const collect = (binary: string, root: string) => {
  const deltas: Array<string> = [];

  const answer = Effect.scoped(
    claudeAside(binary, job, root, (text) => Effect.sync(() => void deltas.push(text)))
  );

  return { deltas, answer };
};

/** The value after `flag` in an argv. */
const after = (argv: ReadonlyArray<string>, flag: string) => argv[argv.indexOf(flag) + 1];

test("Claude answers an Aside in print mode with every tool, server, hook and setting off", async () => {
  const { root, binary } = fake(`
await Bun.write('input.txt', await Bun.stdin.text());
await Bun.write('argv.json', JSON.stringify(process.argv.slice(2)));
await Bun.write('env.json', JSON.stringify(process.env));
const say = (o) => console.log(JSON.stringify(o));
say({type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'hm'}}});
say({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'Parsing '}}});
say({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'files.'}}});
say({type:'result',subtype:'success',is_error:false,result:'Parsing files.'});
`);

  const { deltas, answer } = collect(binary, root);

  expect(await Effect.runPromise(answer)).toBe("Parsing files.");
  expect(deltas).toEqual(["Parsing ", "files."]);
  expect(await Bun.file(join(root, "input.txt")).text()).toBe("What is it doing?");

  const argv = Schema.decodeUnknownSync(Schema.Array(Schema.String))(
    await Bun.file(join(root, "argv.json")).json()
  );

  expect(after(argv, "--tools")).toBe("");
  expect(after(argv, "--mcp-config")).toBe('{"mcpServers":{}}');
  expect(after(argv, "--settings")).toBe('{"disableAllHooks":true}');
  expect(after(argv, "--setting-sources")).toBe("");
  expect(after(argv, "--system-prompt")).toBe("Answer briefly.");
  expect(after(argv, "--model")).toBe("m");
  expect(argv).toContain("--no-session-persistence");
  expect(argv).toContain("--strict-mcp-config");
  expect(argv).toContain("--disable-slash-commands");
  expect(argv).not.toContain("--json-schema");
  expect(argv).not.toContain("--allowedTools");
  expect(argv).not.toContain("--effort");
  // No CLAUDE.md of any scope and no auto-memory, whatever the user's settings say.
  expect(await Bun.file(join(root, "env.json")).json()).toMatchObject({
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  });
}, 15_000);

test.each([
  [
    "exits before a result",
    "console.log(JSON.stringify({type:'stream_event',event:{delta:{text:'Half'}}})); process.exit(3);",
    ["Half"],
    "Claude Code exited before answering",
  ],
  [
    "reports an error result",
    "console.log(JSON.stringify({type:'stream_event',event:{delta:{text:'Partial'}}})); console.log(JSON.stringify({type:'result',subtype:'error_during_execution',is_error:true}));",
    ["Partial"],
    "Claude Code did not complete the answer",
  ],
])(
  "a Claude Aside that %s fails after streaming what it wrote",
  async (_, source, expectedDeltas, expectedMessage) => {
    const { root, binary } = fake(source);
    const { deltas, answer } = collect(binary, root);
    const result = await Effect.runPromise(Effect.result(answer));

    expect(deltas).toEqual(expectedDeltas);
    expect(Result.isFailure(result) && result.failure._tag).toBe("HarnessError");
    expect(Result.isFailure(result) && result.failure.message).toBe(expectedMessage);
  },
  15_000
);

test("stopping a Claude Aside kills its process", async () => {
  const { root, binary } = fake(`
await Bun.write('started.tmp', String(process.pid));
require('node:fs').renameSync('started.tmp', 'started');
setInterval(() => {}, 1000);
`);

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkScoped(collect(binary, root).answer);
        const deadline = Date.now() + 12_000;

        while (!(yield* Effect.promise(() => Bun.file(join(root, "started")).exists()))) {
          if (fiber.pollUnsafe() !== undefined)
            return yield* Effect.die(new Error("Claude Aside exited before writing started pid"));

          if (Date.now() > deadline)
            return yield* Effect.die(new Error("timed out waiting for Claude Aside to start"));
          yield* Effect.sleep(10);
        }

        const raw = yield* Effect.promise(() => Bun.file(join(root, "started")).text());
        const pid = Number(raw.trim());

        expect(Number.isInteger(pid) && pid > 0).toBe(true);
        yield* Fiber.interrupt(fiber);
        expect(isRunning(pid)).toBe(false);
      })
    )
  );
}, 15_000);

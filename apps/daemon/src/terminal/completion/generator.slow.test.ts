import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { TerminalCompletionError } from "@polaris/protocol";
import { Effect, Fiber, Layer, Schedule } from "effect";
import { RpcTest } from "effect/rpc";
import { makeFakeBlobChannel } from "../../files/testing.ts";
import { isRunning } from "../../platform/processes.ts";
import { scopedTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { TerminalRpcs, TerminalRpcsLive } from "../TerminalRpcs.ts";
import { TerminalsLive } from "../Terminals.ts";
import type { Request } from "./command.ts";

const terminalLayer = TerminalRpcsLive.pipe(
  Layer.provide(
    Layer.mergeAll(TerminalsLive, EventStore.layerSqlite(":memory:"), makeFakeBlobChannel().layer)
  )
);

const bun = (source: string, ...args: ReadonlyArray<string>) => [
  process.execPath,
  "--no-env-file",
  "-e",
  source,
  ...args,
];

const harness = Effect.gen(function* () {
  const cwd = yield* scopedTempDir("pl-completion-");
  const client = yield* RpcTest.makeClient(TerminalRpcs);

  const open = () =>
    client["terminal.open"]({ cwd, cols: 80, rows: 24, argv: bun("setInterval(() => {}, 1000)") });

  const { terminalId } = yield* open();

  const generate = (script: Request["script"], options?: Omit<Partial<Request>, "script">) =>
    client["terminal.completionGenerate"]({ cwd, terminalId, script, ...options });

  return { cwd, generate, open, terminalId, client };
});

const check = <A, E>(body: Effect.Effect<A, E, Effect.Services<typeof harness>>) =>
  Effect.runPromise(Effect.scoped(body.pipe(Effect.provide(terminalLayer))));

const spawnAndWait = (source: string) => `
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", ${JSON.stringify(source)}, process.argv[1]], {
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore'
  });
  await child.exited;
`;

const treeScript = (pidFile: string) =>
  bun(
    spawnAndWait(
      spawnAndWait(`
    await Bun.write(process.argv[1], String(process.pid));
    setInterval(() => {}, 1000);
  `)
    ),
    pidFile
  );

const awaitPid = (path: string) =>
  Effect.tryPromise(async (signal) => {
    while (!signal.aborted) {
      const pid = Number(await readFile(path, "utf8").catch(() => ""));

      if (pid > 0) return pid;
      await Bun.sleep(10);
    }

    throw new Error("Generator did not start its child");
  }).pipe(Effect.timeout("2 seconds"));

const timedOut = new TerminalCompletionError({ message: "Generator timed out" });

const interrupted = new TerminalCompletionError({ message: "Generator was interrupted" });

test("an argv generator receives metacharacters literally, uses the requested cwd, and keeps its exit status", async () => {
  await check(
    Effect.gen(function* () {
      const { cwd, generate } = yield* harness;
      const literal = "$HOME && echo no";

      const result = yield* generate(
        bun("console.log(process.cwd()); console.log(process.argv[1]); process.exit(3)", literal)
      );

      expect(result).toEqual({
        stdout: `${cwd}\n${literal}\n`,
        exitCode: 3,
        truncated: false,
        cached: false,
      });
      expect((yield* generate("echo shell-output")).stdout.trim()).toBe("shell-output");
    })
  );
});

test("a timeout kills a running generator's grandchild before returning", async () => {
  await check(
    Effect.gen(function* () {
      const { cwd, generate } = yield* harness;
      const file = join(cwd, "child.pid");

      const request = yield* generate(treeScript(file), { timeoutMs: 1_200 }).pipe(
        Effect.flip,
        Effect.forkScoped
      );

      const pid = yield* awaitPid(file);

      expect(isRunning(pid)).toBe(true);
      expect(yield* Fiber.join(request)).toEqual(timedOut);
      expect(isRunning(pid)).toBe(false);
    })
  );
}, 6_000);

test("a generator retains the first 256 KiB and marks excess stdout as truncated", async () => {
  const result = await check(
    Effect.gen(function* () {
      const { generate } = yield* harness;

      return yield* generate(bun("process.stdout.write('a'.repeat(300000) + 'END')"));
    })
  );

  expect(result).toEqual({
    stdout: "a".repeat(262144),
    truncated: true,
    exitCode: 0,
    cached: false,
  });
});

test("cache hits do not rerun a script, and the cache separates Terminal, directory, and script", async () => {
  await check(
    Effect.gen(function* () {
      const { cwd, generate, open } = yield* harness;
      const otherDir = yield* scopedTempDir("pl-completion-other-");
      const { terminalId: otherTerminal } = yield* open();
      const file = join(cwd, "value.txt");
      const script = bun("console.log(await Bun.file(process.argv[1]).text())", file);

      writeFileSync(file, "initial");
      expect(yield* generate(script)).toMatchObject({ stdout: "initial\n", cached: false });
      writeFileSync(file, "changed");
      expect(yield* generate(script, { cacheKey: "another-caller" })).toMatchObject({
        stdout: "initial\n",
        cached: true,
      });
      expect(yield* generate(script, { terminalId: otherTerminal })).toMatchObject({
        stdout: "changed\n",
        cached: false,
      });
      expect(yield* generate(script, { cwd: otherDir })).toMatchObject({
        stdout: "changed\n",
        cached: false,
      });
      expect(yield* generate(bun("console.log('different')"))).toMatchObject({
        stdout: "different\n",
        cached: false,
      });
    })
  );
});

test("an expired cache entry is refreshed on demand", async () => {
  await check(
    Effect.gen(function* () {
      const { cwd, generate } = yield* harness;
      const file = join(cwd, "value.txt");
      const script = bun("console.log(await Bun.file(process.argv[1]).text())", file);

      writeFileSync(file, "first");
      expect(yield* generate(script)).toMatchObject({ stdout: "first\n", cached: false });
      writeFileSync(file, "fresh");

      const refreshed = yield* generate(script).pipe(
        Effect.repeat({
          until: (output) => !output.cached,
          schedule: Schedule.spaced("40 millis"),
        }),
        Effect.timeout("4 seconds")
      );

      expect(refreshed).toMatchObject({ stdout: "fresh\n", cached: false });
    })
  );
});

test("a full Terminal rejects another key but a replacement cancels the old process", async () => {
  await check(
    Effect.gen(function* () {
      const { cwd, generate } = yield* harness;
      const firstFile = join(cwd, "first.pid");
      const secondFile = join(cwd, "second.pid");

      const first = yield* generate(treeScript(firstFile), {
        cacheKey: "first",
        timeoutMs: 5_000,
      }).pipe(Effect.flip, Effect.forkScoped);

      const second = yield* generate(treeScript(secondFile), {
        cacheKey: "second",
        timeoutMs: 5_000,
      }).pipe(Effect.forkScoped);

      const firstPid = yield* awaitPid(firstFile);
      const secondPid = yield* awaitPid(secondFile);
      const replacement = bun("console.log('latest')");

      expect(yield* Effect.flip(generate(replacement, { cacheKey: "third" }))).toEqual(
        new TerminalCompletionError({ message: "Too many generators are running" })
      );
      expect(yield* generate(replacement, { cacheKey: "first" })).toMatchObject({
        stdout: "latest\n",
        cached: false,
      });
      expect(yield* Fiber.join(first)).toEqual(interrupted);
      expect(isRunning(firstPid)).toBe(false);
      expect(isRunning(secondPid)).toBe(true);
      yield* Fiber.interrupt(second);
      yield* Effect.promise(async (signal) => {
        while (!signal.aborted && isRunning(secondPid)) await Bun.sleep(10);
      }).pipe(Effect.timeout("2 seconds"));
      expect(isRunning(secondPid)).toBe(false);
    })
  );
}, 8_000);

test("completion reports a missing cwd instead of starting the generator elsewhere", async () => {
  await check(
    Effect.gen(function* () {
      const { cwd, generate } = yield* harness;
      const missing = join(cwd, "not-created");

      expect(
        yield* Effect.flip(generate(bun("console.log('must not run')"), { cwd: missing }))
      ).toEqual(
        new TerminalCompletionError({
          message: `Generator cwd is not an existing directory: ${missing}`,
        })
      );
    })
  );
});

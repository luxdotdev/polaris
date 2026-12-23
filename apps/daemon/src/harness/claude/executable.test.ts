import { expect, test } from "bun:test";
import { copyFileSync, linkSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { PassThrough } from "node:stream";
import { Deferred, Effect, Fiber, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { SessionId, TurnId } from "@polaris/protocol";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeClaudeDriver } from "./ClaudeDriver.ts";
import { FakeClaude, holdClaudeProcess } from "./fakeClaude.ts";
import { claudeExecutable, type Start, spawnWith } from "./executable.ts";
import { tempDir } from "../../platform/tempDir.testing.ts";

const SHIM = "C:\\npm\\claude.cmd";

test(
  "a timed-out Claude close confirms only after every child spawned by that query exits",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fake = new FakeClaude();

          const driver = makeClaudeDriver({
            query: fake.query,
            claudePath: () => process.execPath,
          });

          const session = yield* driver.open({
            sessionId: SessionId.make("exit-receipt"),
            cwd: process.cwd(),
            permissionMode: "supervised",
            model: null,
            effort: null,
            resumeCursor: null,
          });

          expect(session.ownerExit!()).toBeUndefined();

          const release = holdClaudeProcess(fake.options!);
          yield* Effect.addFinalizer(() => Effect.promise(release));
          const exit = session.ownerExit?.();

          if (exit === undefined) throw new Error("no receipt for the spawned Claude process");
          const proof = yield* Effect.forkChild(exit);
          const releaseSecond = holdClaudeProcess(fake.options!);
          yield* Effect.addFinalizer(() => Effect.promise(releaseSecond));

          const ended = yield* Effect.forkChild(
            session.events.pipe(Stream.filter(HarnessEvent.$is("Exited")), Stream.runHead)
          );

          yield* session.sendTurn({
            turnId: TurnId.make("delayed"),
            prompt: "Wait",
            attachments: [],
            model: null,
            effort: null,
          });
          expect(yield* session.closeIfExclusive!(Effect.succeed(false))).toBe(false);
          expect(fake.closed).toBe(false);
          const began = Deferred.makeUnsafe<void>();

          const closing = yield* Effect.forkChild(
            session.closeIfExclusive!(
              Deferred.succeed(began, undefined).pipe(Effect.as(true))
            ).pipe(Effect.uninterruptible)
          );

          yield* Deferred.await(began);
          yield* TestClock.adjust("6 seconds");
          expect(yield* Fiber.join(closing)).toBe(false);
          expect(fake.closed).toBe(true);
          expect(proof.pollUnsafe()).toBeUndefined();
          expect(ended.pollUnsafe()).toBeUndefined();
          yield* Effect.promise(release);
          expect(proof.pollUnsafe()).toBeUndefined();
          yield* Effect.promise(releaseSecond);
          yield* Fiber.join(proof);
          expect(yield* Fiber.join(ended)).toMatchObject({ value: { error: null } });
          expect(yield* session.closeIfExclusive!(Effect.succeed(true))).toBe(true);
        })
      ).pipe(Effect.provide(TestClock.layer()))
    ),
  60_000
);

test.each([
  {
    name: "npm's claude.exe is started directly",
    launch: { program: "C:\\npm\\node_modules\\claude\\bin\\claude.exe", args: [] },
    expected: { pathToClaudeCodeExecutable: "C:\\npm\\node_modules\\claude\\bin\\claude.exe" },
  },
  {
    name: "a node the shim doesn't name by absolute path isn't trusted",
    launch: { program: "node.exe", args: ["C:\\npm\\node_modules\\claude\\cli.js"] },
    expected: { pathToClaudeCodeExecutable: SHIM },
  },
  {
    name: "a shim the SDK can't run another way keeps its path",
    launch: { program: "C:\\perl\\perl.exe", args: ["C:\\npm\\node_modules\\claude\\cli"] },
    expected: { pathToClaudeCodeExecutable: SHIM },
  },
])("$name", ({ launch, expected }) => {
  expect(claudeExecutable(SHIM, launch)).toEqual(expected);
});

test("npm's cli.js runs under the shim's own node, never a bare one", async () => {
  const seen = tempDir("polaris-node-");
  const node = join(seen, process.platform === "win32" ? "node.exe" : "node");

  // A hard link can't cross volumes (CI's temp is on another drive on Windows).
  try {
    linkSync(process.execPath, node);
  } catch {
    copyFileSync(process.execPath, node);
  }

  const options = claudeExecutable(SHIM, {
    program: node,
    args: ["C:\\npm\\node_modules\\claude\\cli.js"],
  });

  expect(options.pathToClaudeCodeExecutable).toBe("C:\\npm\\node_modules\\claude\\cli.js");
  expect(options.executable).toBe("node");

  // The SDK asks for `node`; the spawn runs the absolute program the shim named instead.
  const script = join(seen, "argv.js");
  writeFileSync(
    script,
    "console.log(JSON.stringify([process.execPath, ...process.argv.slice(2)]))"
  );

  const child = options.spawnClaudeCodeProcess?.({
    command: "node",
    args: [script, "--print"],
    cwd: seen,
    // No PATH: a bare `node` can't be found, so only the shim's absolute node can run.
    env: { ...process.env, PATH: "", Path: "" },
    signal: new AbortController().signal,
  });

  if (child === undefined) throw new Error("spawnClaudeCodeProcess was not provided");

  const exited = new Promise((resolve) => child.on("exit", resolve));
  const out = await new Response(child.stdout).text();

  // Windows can't remove the copied node while it still runs.
  await exited;

  // A hard link has two names and macOS may report either: compare the file, not the path.
  const [ran = "", ...argv] = Schema.decodeUnknownSync(Schema.Array(Schema.String))(
    JSON.parse(out)
  );

  const identity = (path: string) => ({ dev: statSync(path).dev, ino: statSync(path).ino });

  expect(identity(ran)).toEqual(identity(node));
  expect(argv).toEqual(["--print"]);
}, 60_000);

test("a child gone without the exit Bun lost still exits for the SDK (ENG-357)", async () => {
  // A child node never reports exiting: its stdout closes, its PID is gone, `exit` never comes.
  const silent: Start = () => {
    const stdout = new PassThrough();

    const child = Object.defineProperties(new ChildProcess(), {
      pid: { value: 999_999 },
      stdin: { value: new PassThrough() },
      stdout: { value: stdout },
      stderr: { value: new PassThrough() },
    });

    queueMicrotask(() => stdout.end());

    // SAFETY: the properties defined above give the child its three pipes.
    return child as ChildProcessWithoutNullStreams;
  };

  const child = spawnWith(process.execPath, silent, {
    intervalMs: 1,
    gone: async () => true,
  })({
    command: "node",
    args: [],
    env: {},
    signal: new AbortController().signal,
  });

  const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
  child.stdout.resume();

  expect(await exited).toBeNull();
}, 60_000);

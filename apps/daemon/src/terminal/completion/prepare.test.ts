import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TerminalCompletionError } from "@polaris/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { scopedTempDir } from "../../platform/tempDir.testing.ts";
import { emptyModel } from "../../store/model.ts";
import { Terminals, TerminalsLive } from "../Terminals.ts";
import { resolveGeneratorDirectory } from "./directories.ts";
import { terminalCompletion } from "./index.ts";

const IDLE = [process.execPath, "-e", "setInterval(() => {}, 1000)"];

const harness = Effect.gen(function* () {
  const cwd = yield* scopedTempDir("pl-prepare-");
  const terminals = yield* Terminals;

  const terminalId = yield* terminals.open({
    cwd,
    cols: 80,
    rows: 24,
    argv: IDLE,
  });

  const entered = yield* Deferred.make<void>();
  const enteredSecond = yield* Deferred.make<void>();

  let now = 0;
  const lookup = Promise.withResolvers<string>();
  const release = () => lookup.resolve(cwd);
  yield* Effect.addFinalizer(() => Effect.sync(release));

  const { generate } = terminalCompletion(terminals, Effect.succeed(emptyModel), {
    now: () => now,
    resolveDirectory: async (_root, path) => {
      if (path === cwd) return cwd;
      const pending = path === join(cwd, "blocked-two") ? enteredSecond : entered;
      Effect.runSync(Deferred.succeed(pending, undefined));

      return lookup.promise;
    },
  });

  const request = { terminalId, cwd, script: [process.execPath, "-e", "console.log('ready')"] };

  const advance = (ms: number) => {
    now += ms;
  };

  /** Another Terminal in the same folder. */
  const openAnother = terminals.open({ cwd, cols: 80, rows: 24, argv: IDLE });

  return { generate, entered, enteredSecond, request, advance, openAnother };
});

const check = <A, E>(body: Effect.Effect<A, E, Effect.Services<typeof harness>>) =>
  Effect.runPromise(Effect.scoped(body.pipe(Effect.provide(TerminalsLive))));

test("generator cwd resolution runs within its deadline", () =>
  check(
    Effect.gen(function* () {
      const { generate, request } = yield* harness;

      const error = yield* generate({
        ...request,
        cwd: join(request.cwd, "blocked"),
        timeoutMs: 30,
      }).pipe(Effect.flip, Effect.timeout("1 second"));

      expect(error).toEqual(new TerminalCompletionError({ message: "Generator timed out" }));
    })
  ));

test("a directory outside the Terminal scope is rejected without consulting the resolver", () =>
  check(
    Effect.gen(function* () {
      const { generate, entered, request } = yield* harness;

      const result = yield* Effect.flip(
        generate({ ...request, cwd: join(request.cwd, ".."), timeoutMs: 40 })
      );

      expect(result).toEqual(new TerminalCompletionError({ message: "Invalid generator cwd" }));
      expect(yield* Deferred.isDone(entered)).toBe(false);
    })
  ));

test("a fixed-policy cache hit still works while the Terminal's cwd lookup slots are busy", () =>
  check(
    Effect.gen(function* () {
      const { generate, entered, enteredSecond, request } = yield* harness;
      yield* generate(request);

      const forkBlocked = (cacheKey: string) =>
        generate({ ...request, cwd: join(request.cwd, cacheKey), cacheKey, timeoutMs: 5_000 }).pipe(
          Effect.forkScoped
        );

      const first = yield* forkBlocked("blocked-one");
      yield* Deferred.await(entered);
      const second = yield* forkBlocked("blocked-two");
      yield* Deferred.await(enteredSecond);

      expect(yield* generate(request)).toMatchObject({ stdout: "ready\n", cached: true });
      yield* Fiber.interrupt(first);
      yield* Fiber.interrupt(second);
    })
  ));

test("cwd lookup capacity is held until the filesystem work settles, even after the deadline", () =>
  check(
    Effect.gen(function* () {
      const { generate, request } = yield* harness;

      for (const path of ["blocked-one", "blocked-two"]) {
        const stopped = yield* Effect.flip(
          generate({ ...request, cwd: join(request.cwd, path), timeoutMs: 30 })
        );

        expect(stopped).toEqual(new TerminalCompletionError({ message: "Generator timed out" }));
      }

      const full = yield* Effect.flip(generate(request));
      expect(full).toEqual(
        new TerminalCompletionError({ message: "Too many generator cwd lookups" })
      );
    })
  ));

test("V-147: lookups that hang in other Terminals don't refuse one in a healthy folder", () =>
  check(
    Effect.gen(function* () {
      const { generate, openAnother, request } = yield* harness;
      const others = yield* Effect.all(Array.from({ length: 8 }, () => openAnother));

      const hung = yield* Effect.forEach(
        others.flatMap((terminalId) =>
          ["blocked-one", "blocked-two"].map((path) => ({ terminalId, path }))
        ),
        ({ terminalId, path }) =>
          Effect.flip(
            generate({ ...request, terminalId, cwd: join(request.cwd, path), timeoutMs: 30 })
          ),
        { concurrency: "unbounded" }
      );

      expect(new Set(hung.map(({ message }) => message))).toEqual(new Set(["Generator timed out"]));
      expect(yield* generate({ ...request, timeoutMs: 5_000 })).toMatchObject({
        stdout: "ready\n",
      });
    })
  ));

test("an expired cache entry is refreshed on demand", () =>
  check(
    Effect.gen(function* () {
      const { advance, generate, request } = yield* harness;
      const file = join(request.cwd, "value.txt");

      const read = () =>
        generate({
          ...request,
          timeoutMs: 5_000,
          script: [
            process.execPath,
            "-e",
            "console.log(await Bun.file(process.argv[1]).text())",
            file,
          ],
        });

      writeFileSync(file, "first");
      expect(yield* read()).toMatchObject({ stdout: "first\n", cached: false });
      writeFileSync(file, "fresh");
      advance(1_999);
      expect(yield* read()).toMatchObject({ stdout: "first\n", cached: true });
      advance(1);
      expect(yield* read()).toMatchObject({ stdout: "fresh\n", cached: false });
    })
  ));

test.skipIf(process.platform === "win32")(
  "a generator cwd resolves as the launch check does, through links, and only to a folder inside",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = realpathSync(yield* scopedTempDir("pl-resolve-"));
          const outside = realpathSync(yield* scopedTempDir("pl-outside-"));
          const signal = new AbortController().signal;
          const odd = join(root, "-a 'b' $HOME\n");
          mkdirSync(odd);
          symlinkSync(odd, join(root, "link"));
          symlinkSync(outside, join(root, "escape"));
          writeFileSync(join(root, "file"), "");

          const resolve = (name: string, signalled = signal) =>
            Effect.promise(() => resolveGeneratorDirectory(root, join(root, name), signalled));

          const refused = new TerminalCompletionError({ message: "Invalid generator cwd" });

          expect(yield* resolve("link")).toBe(odd);
          expect(yield* resolve("escape")).toEqual(refused);
          expect(yield* resolve("file")).toEqual(refused);
          expect(yield* resolve("missing")).toEqual(refused);
          expect(yield* resolve("link", AbortSignal.abort())).toEqual(refused);

          // The launch check compares with the name on disk, whatever case the caller used.
          if (process.platform === "darwin") {
            mkdirSync(join(root, "Case"));
            expect(yield* resolve("cASE")).toBe(join(root, "Case"));
          }
        })
      )
    )
);

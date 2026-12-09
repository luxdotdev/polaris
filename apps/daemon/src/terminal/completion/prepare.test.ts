import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { TerminalCompletionError } from "@polaris/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { scopedTempDir } from "../../platform/tempDir.testing.ts";
import { emptyModel } from "../../store/model.ts";
import { Terminals, TerminalsLive } from "../Terminals.ts";
import { terminalCompletion } from "./index.ts";

const harness = Effect.gen(function* () {
  const cwd = yield* scopedTempDir("pl-prepare-");
  const terminals = yield* Terminals;

  const terminalId = yield* terminals.open({
    cwd,
    cols: 80,
    rows: 24,
    argv: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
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

  return { generate, entered, enteredSecond, request, advance };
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

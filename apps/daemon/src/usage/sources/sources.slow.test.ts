import { describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { PlanLimit } from "@polaris/protocol";
import { Clock, Effect, Exit, Fiber, Queue, Scope } from "effect";
import { TestClock } from "effect/testing";
import { usageCommand } from "./command.ts";
import type { SourceInventory } from "./cache.ts";
import { type LimitSourceOptions, startLimitSources } from "./index.ts";
import {
  agyOutput,
  agyUsedIn,
  codexOutput,
  fakeSource,
  manualPollClock,
  printJson,
  publishFileScript,
  SIGNED_OUT,
  waitForFile,
  withSourcePath,
} from "./testing.ts";
import { publishFile } from "../../../../../tooling/test/publishFile.ts";

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect.pipe(Effect.timeout("15 seconds"))));

describe.skipIf(process.platform === "win32")("installed usage CLI sources", () => {
  test.each([undefined, false])("CodexBar setting %s, independent of agy", (setting) =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const called = join(root, "called");
        fakeSource(
          root,
          "codexbar",
          `
      if (Bun.argv.slice(-2).join(" ") !== "usage --json") process.exit(1);
      if (process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.POLARIS_HANDOFF) process.exit(2);
      await Bun.write(${JSON.stringify(called)}, "yes");
      ${printJson(codexOutput())}
    `
        );
        fakeSource(root, "agy", printJson(agyOutput));
        const readings = yield* Queue.unbounded<PlanLimit>();

        const { codexbarFound, refresh } = yield* startLimitSources(
          {
            env: {
              ...agyUsedIn(root),
              CLAUDE_CODE_OAUTH_TOKEN: "synthetic",
              POLARIS_HANDOFF: "synthetic",
            },
            codexBarSetting: Effect.succeed(setting),
            fallbackDirs: [],
          },
          (limit) => Queue.offer(readings, limit).pipe(Effect.asVoid)
        );

        expect(codexbarFound).toBe(true);
        yield* refresh;
        expect((yield* Queue.take(readings)).provider).toBe("antigravity");
        expect((yield* Queue.take(readings)).provider).toBe("antigravity");

        if (setting === undefined) {
          expect((yield* Queue.take(readings)).source).toBe("codexbar");
          expect(readFileSync(called, "utf8")).toBe("yes");
        } else {
          expect(existsSync(called)).toBe(false);
        }
      })
    )
  );

  test("usage CLIs inherit only standard locale keys with locale-shaped values", () =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const capture = join(root, "locale-env");

        const locales = {
          LANG: "en_US.UTF-8",
          LC_ALL: "C.UTF-8",
          LC_CTYPE: "POSIX",
          LC_MESSAGES: "fr_FR",
          LC_NUMERIC: "de_DE.UTF-8",
          LC_TIME: "en_GB.UTF-8",
          LC_COLLATE: "sv_SE",
        };

        const rejected = {
          LANGUAGE: "en:fr",
          LC_TOKEN: "C",
          LC_SECRET: "synthetic-locale-secret",
          LC_PAPER: "en_US.UTF-8",
          LC_MONETARY: "synthetic/key with spaces",
        };

        const keys = Object.keys({ ...locales, ...rejected });
        fakeSource(
          root,
          "agy",
          `await Bun.write(${JSON.stringify(capture)}, JSON.stringify(Object.fromEntries(
             ${JSON.stringify(keys)}.map(key => [key, process.env[key]])
           ))); ${printJson(agyOutput)}`
        );
        const reports = yield* Queue.unbounded<PlanLimit>();

        const { refresh } = yield* startLimitSources(
          {
            env: { ...agyUsedIn(root), ...locales, ...rejected },
            fallbackDirs: [],
            codexBarSetting: Effect.succeed(false),
          },
          (limit) => Queue.offer(reports, limit).pipe(Effect.asVoid)
        );

        yield* refresh;
        yield* Queue.take(reports);
        expect(readFileSync(capture, "utf8")).toEqual(JSON.stringify(locales));
      })
    ));

  /** A fake agy, and each answer the source took from it, with when it was taken. */
  const agyAnswers = (agyCode: string) =>
    Effect.gen(function* () {
      const root = yield* withSourcePath;
      fakeSource(root, "agy", agyCode);
      fakeSource(root, "codexbar", printJson(codexOutput()));
      const answers = yield* Queue.unbounded<string>();

      const source = yield* startLimitSources(
        { env: agyUsedIn(root), fallbackDirs: [], codexBarSetting: Effect.succeed(null) },
        () => Effect.void,
        () => Effect.void,
        (inventory) =>
          Effect.flatMap(Clock.currentTimeMillis, (now) =>
            Queue.offer(answers, `${inventory.source} at ${now / 60_000}`)
          ).pipe(Effect.asVoid)
      );

      return { ...source, answers };
    });

  test("the timer asks agy only while something holds it (V-29)", () =>
    run(
      Effect.gen(function* () {
        const { answers, holdAgy } = yield* agyAnswers(printJson(agyOutput));

        yield* TestClock.adjust("5 minutes");
        expect(yield* Queue.take(answers)).toBe("codexbar at 5");

        const held = yield* Scope.make();
        yield* Scope.provide(holdAgy(), held);
        expect(yield* Queue.take(answers)).toBe("agy at 5");
        yield* TestClock.adjust("5 minutes");
        expect([yield* Queue.take(answers), yield* Queue.take(answers)].toSorted()).toEqual([
          "agy at 10",
          "codexbar at 10",
        ]);

        yield* Scope.close(held, Exit.void);
        yield* TestClock.adjust("5 minutes");
        expect(yield* Queue.take(answers)).toBe("codexbar at 15");
        yield* TestClock.adjust("5 minutes");
        expect(yield* Queue.take(answers)).toBe("codexbar at 20");
      }).pipe(Effect.provide(TestClock.layer()))
    ));

  test("a signed-out agy is asked less and less, and at once for a new look (V-29)", () =>
    run(
      Effect.gen(function* () {
        const { answers, holdAgy } = yield* agyAnswers(
          `console.error(${JSON.stringify(SIGNED_OUT)}); process.exit(1);`
        );

        const agyAt: Array<string> = [];

        /** Each tick's CodexBar answer is awaited, so agy's turn in it is over. */
        const pass = (minutes: number) =>
          Effect.gen(function* () {
            for (let waited = 0; waited < minutes; waited += 5) {
              yield* TestClock.adjust("5 minutes");
              let answer = yield* Queue.take(answers);

              while (!answer.startsWith("codexbar")) {
                agyAt.push(answer);
                answer = yield* Queue.take(answers);
              }
            }
          });

        yield* holdAgy();
        expect(yield* Queue.take(answers)).toBe("agy at 0");
        yield* pass(60);
        agyAt.push(...(yield* Queue.clear(answers)));
        expect(agyAt).toEqual(["agy at 10", "agy at 30"]);

        yield* TestClock.adjust("1 minute");
        yield* holdAgy();
        expect(yield* Queue.take(answers)).toBe("agy at 61");
      }).pipe(Effect.provide(TestClock.layer()))
    ));

  test("both CLI sources skip queued and new refreshes inside the one-minute floor", () =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const gate = join(root, "continue");
        const started = join(root, "agy-started");
        const agyRuns = join(root, "agy-runs");
        const barRuns = join(root, "bar-runs");
        fakeSource(
          root,
          "agy",
          `
          const { appendFileSync, existsSync } = require("node:fs");
          appendFileSync(${JSON.stringify(agyRuns)}, "start\\n");
          ${publishFileScript(started, '"started"')}
          while (!existsSync(${JSON.stringify(gate)})) await Bun.sleep(10);
          ${printJson(agyOutput)}
        `
        );
        fakeSource(
          root,
          "codexbar",
          `
          require("node:fs").appendFileSync(${JSON.stringify(barRuns)}, "start\\n");
          ${printJson(codexOutput())}
        `
        );
        const { clock, advance } = yield* manualPollClock;
        const decisions = yield* Queue.unbounded<bigint>();
        let decisionAt = 0n;

        const observedClock: Clock.Clock = {
          ...clock,
          monotonicTimeNanos: clock.monotonicTimeNanos.pipe(
            Effect.tap((time) =>
              Effect.sync(() => {
                decisionAt = time;
                Queue.offerUnsafe(decisions, time);
              })
            )
          ),
        };

        const twoDecisions = Effect.all([Queue.take(decisions), Queue.take(decisions)]);

        yield* Effect.gen(function* () {
          const polls = yield* Queue.unbounded<{ source: string; decisionAt: bigint }>();

          const { refresh } = yield* startLimitSources(
            { env: agyUsedIn(root), fallbackDirs: [], codexBarSetting: Effect.succeed(null) },
            () => Effect.void,
            () => Effect.void,
            ({ source }) => Queue.offer(polls, { source, decisionAt }).pipe(Effect.asVoid)
          );

          const waitForBoth = Effect.all([Queue.take(polls), Queue.take(polls)]);
          yield* refresh;
          yield* waitForFile(started);
          yield* Effect.all([refresh, refresh, refresh], { concurrency: "unbounded" });
          publishFile(gate, "go");
          expect(yield* waitForBoth).toEqual([
            { source: "agy", decisionAt: 0n },
            { source: "codexbar", decisionAt: 0n },
          ]);
          expect(yield* twoDecisions).toEqual([0n, 0n]);
          expect(yield* twoDecisions).toEqual([0n, 0n]);
          advance(59_999);
          yield* refresh;
          expect(yield* twoDecisions).toEqual([59_999_000_000n, 59_999_000_000n]);
          advance(1);
          yield* refresh;
          expect(yield* waitForBoth).toEqual([
            { source: "agy", decisionAt: 60_000_000_000n },
            { source: "codexbar", decisionAt: 60_000_000_000n },
          ]);
          expect(readFileSync(agyRuns, "utf8")).toBe("start\nstart\n");
          expect(readFileSync(barRuns, "utf8")).toBe("start\nstart\n");
        }).pipe(Effect.provideService(Clock.Clock, observedClock));
      })
    ));

  /** Polls once and says what the sources reported to the cache. */
  const polledOnce = (options: Partial<LimitSourceOptions>) =>
    Effect.gen(function* () {
      const inventories: Array<SourceInventory> = [];

      const { refresh } = yield* startLimitSources(
        { fallbackDirs: [], codexBarSetting: Effect.succeed(true), ...options },
        () => Effect.void,
        () => Effect.void,
        (inventory) => Effect.sync(() => void inventories.push(inventory))
      );

      yield* refresh;

      return inventories;
    });

  /** CodexBar is polled after agy in a pass, so its inventory says agy's turn is over. */
  const untilCodexBar = (inventories: ReadonlyArray<SourceInventory>) =>
    Effect.gen(function* () {
      while (!inventories.some(({ source }) => source === "codexbar"))
        yield* Effect.sleep("10 millis");
    });

  test("agy is not run on a Host where the user never ran it, and is once they have (V-29)", () =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const ran = join(root, "ran");
        fakeSource(
          root,
          "agy",
          `await Bun.write(${JSON.stringify(ran)}, ""); ${printJson(agyOutput)}`
        );
        fakeSource(root, "codexbar", printJson(codexOutput()));

        yield* untilCodexBar(yield* polledOnce({ env: { HOME: root, PATH: root } }));
        expect(existsSync(ran)).toBe(false);

        yield* untilCodexBar(yield* polledOnce({ env: agyUsedIn(root) }));
        expect(existsSync(ran)).toBe(true);
      })
    ));

  test.each([
    ["says it is signed out", SIGNED_OUT, [0]],
    ["fails another way", "Error: network unreachable", []],
  ] as const)(
    "an agy that %s drops its cached windows only when signed out (V-29)",
    (_, stderr, kept) =>
      run(
        Effect.gen(function* () {
          const root = yield* withSourcePath;
          fakeSource(root, "agy", `console.error(${JSON.stringify(stderr)}); process.exit(1);`);
          fakeSource(root, "codexbar", printJson(codexOutput()));
          const inventories = yield* polledOnce({ env: agyUsedIn(root) });
          yield* untilCodexBar(inventories);

          expect(
            inventories.filter(({ source }) => source === "agy").map(({ keys }) => keys.size)
          ).toEqual([...kept]);
        })
      )
  );

  test("POLARIS_ANTIGRAVITY picks the agy the source runs, as it picks the Harness's (V-21)", () =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const own = join(root, "own");
        mkdirSync(own);
        const ran = join(root, "ran");

        const says = (name: string) =>
          `await Bun.write(${JSON.stringify(ran)}, "${name}"); ${printJson(agyOutput)}`;

        fakeSource(root, "agy", says("on PATH"));
        const chosen = fakeSource(own, "agy", says("chosen"));
        fakeSource(root, "codexbar", printJson(codexOutput()));

        const env = { ...agyUsedIn(root), POLARIS_ANTIGRAVITY: chosen };
        yield* untilCodexBar(yield* polledOnce({ env }));
        expect(readFileSync(ran, "utf8")).toBe("chosen");
      })
    ));

  test("CodexBar off the PATH runs only from where no other account could plant it (V-21)", () =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const [dir, app] = [join(root, "brew"), join(root, "app")];
        mkdirSync(dir, { mode: 0o755 });
        mkdirSync(app, { mode: 0o755 });
        const target = fakeSource(app, "codexbar", printJson(codexOutput()));
        symlinkSync(target, join(dir, "codexbar"));

        const found = Effect.map(
          startLimitSources(
            {
              env: { HOME: root, PATH: join(root, "empty") },
              fallbackDirs: [dir],
              codexBarSetting: Effect.succeed(false),
            },
            () => Effect.void
          ),
          ({ codexbarFound }) => codexbarFound
        );

        expect(yield* found).toBe(true);

        for (const path of [dir, app, target]) {
          chmodSync(path, 0o757);
          expect(yield* found).toBe(false);
          chmodSync(path, 0o755);
        }

        rmSync(target);
        expect(yield* found).toBe(false);
      })
    ));

  /** The command's own limit, held until the returned function lets it pass. */
  const heldLimit = (limitMs: number) =>
    Effect.gen(function* () {
      const armed = Promise.withResolvers<() => void>();
      const schedule = globalThis.setTimeout;

      const timers = spyOn(globalThis, "setTimeout").mockImplementation(
        Object.assign(
          (...args: Parameters<typeof schedule>) => {
            const [run, ms] = args;

            if (ms !== limitMs) return schedule(...args);
            armed.resolve(() => run());

            return schedule(() => {}, 0);
          },
          { __promisify__: schedule.__promisify__ }
        )
      );

      yield* Effect.addFinalizer(() => Effect.sync(() => timers.mockRestore()));

      return Effect.map(
        Effect.promise(() => armed.promise),
        (expire) => expire()
      );
    });

  test.each(["timeout", "overflow", "nonzero"])(
    "a CLI %s returns no payload and is reaped",
    (failure) =>
      run(
        Effect.gen(function* () {
          const root = yield* withSourcePath;
          const pidFile = join(root, "pid");

          const code =
            failure === "nonzero"
              ? 'console.log("[]"); process.exit(1);'
              : "await Bun.sleep(60_000);";

          const body = failure === "overflow" ? 'process.stdout.write("x".repeat(1025));' : "";

          const bin = fakeSource(
            root,
            "agy",
            `${publishFileScript(pidFile, "String(process.pid)")} ${body} ${code}`
          );

          const limitMs = 123_456;
          const passLimit = yield* heldLimit(limitMs);

          const running = yield* usageCommand(bin, {
            env: {},
            timeoutMs: limitMs,
            maxBytes: 1024,
          }).pipe(Effect.forkScoped);

          if (failure === "timeout") {
            yield* waitForFile(pidFile);
            yield* passLimit;
          }

          expect(yield* Fiber.join(running)).toBeNull();

          const pid = Number(readFileSync(pidFile, "utf8"));

          if (!Number.isSafeInteger(pid) || pid <= 0)
            throw new Error(`Invalid fake CLI PID: ${pid}`);
          expect(() => process.kill(pid, 0)).toThrow();
        })
      )
  );
});

test("no binaries means no timer or setting read, even if a Client watches", () =>
  run(
    Effect.gen(function* () {
      const root = yield* withSourcePath;
      const live = yield* Clock.Clock;
      let sleeps = 0;

      const clock: Clock.Clock = {
        currentTimeMillis: live.currentTimeMillis,
        currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
        currentTimeNanos: live.currentTimeNanos,
        currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
        monotonicTimeNanos: live.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
        sleep: () =>
          Effect.sync(() => {
            sleeps++;
          }).pipe(Effect.andThen(Effect.never)),
      };

      const found = yield* Effect.gen(function* () {
        const source = yield* startLimitSources(
          {
            env: agyUsedIn(root),
            fallbackDirs: [],
            codexBarSetting: Effect.die("unexpected setting read"),
          },
          () => Effect.die("unexpected limit")
        );

        yield* source.refresh;
        yield* Effect.yieldNow;

        return source.codexbarFound;
      }).pipe(Effect.provideService(Clock.Clock, clock));

      expect(found).toBe(false);
      expect(sleeps).toBe(0);
    })
  ));

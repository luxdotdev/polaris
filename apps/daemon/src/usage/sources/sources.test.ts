import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PlanLimit } from "@polaris/protocol";
import { Clock, Deferred, Effect, Queue, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { usageCommand } from "./command.ts";
import { startLimitSources } from "./index.ts";
import {
  agyOutput,
  codexOutput,
  fakeSource,
  printJson,
  waitForFile,
  withSourcePath,
} from "./testing.ts";

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect.pipe(Effect.timeout("3 seconds"))));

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
            env: { PATH: root, CLAUDE_CODE_OAUTH_TOKEN: "synthetic", POLARIS_HANDOFF: "synthetic" },
            codexBarSetting: Effect.succeed(setting),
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
          yield* refresh;
          expect((yield* Queue.take(readings)).provider).toBe("antigravity");
          expect(existsSync(called)).toBe(false);
        }
      })
    )
  );

  test("the five-minute timer refreshes with no watch", () =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        fakeSource(root, "agy", printJson(agyOutput));
        yield* Effect.gen(function* () {
          const readings = yield* Queue.unbounded<PlanLimit>();
          yield* startLimitSources(
            { searchPath: root, codexBarSetting: Effect.die("CodexBar missing") },
            (limit) => Queue.offer(readings, limit).pipe(Effect.asVoid)
          );
          yield* TestClock.adjust(299_999);
          expect(yield* Queue.size(readings)).toBe(0);
          yield* TestClock.adjust(1);
          const first = yield* Queue.take(readings);
          expect(first).toMatchObject({
            provider: "antigravity",
            observedAt: "1970-01-01T00:05:00.000Z",
          });
          yield* Queue.take(readings);
          yield* TestClock.adjust("5 minutes");
          expect((yield* Queue.take(readings)).observedAt).toBe("1970-01-01T00:10:00.000Z");
        }).pipe(Effect.provide(TestClock.layer()));
      })
    ));

  test("concurrent refresh requests coalesce into one follow-up, without overlapping", () =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const log = join(root, "runs");
        const gate = join(root, "continue");
        fakeSource(
          root,
          "agy",
          `
      const { appendFileSync, existsSync } = require("node:fs");
      const log = ${JSON.stringify(log)};
      appendFileSync(log, "start\\n");
      while (!existsSync(${JSON.stringify(gate)})) await Bun.sleep(10);
      ${printJson(agyOutput)}
      appendFileSync(log, "end\\n");
    `
        );
        const twoPolls = yield* Deferred.make<void>();
        let reports = 0;

        const { refresh } = yield* startLimitSources(
          { searchPath: root, codexBarSetting: Effect.succeed(false) },
          () =>
            Effect.suspend(() =>
              ++reports === 4 ? Deferred.succeed(twoPolls, undefined) : Effect.void
            ).pipe(Effect.asVoid)
        );

        yield* refresh;
        yield* waitForFile(log);
        yield* Effect.all(
          Array.from({ length: 30 }, () => refresh),
          { concurrency: "unbounded" }
        );
        yield* Effect.promise(() => Bun.write(gate, "go"));
        yield* Deferred.await(twoPolls);
        yield* Effect.sleep(40);
        expect(readFileSync(log, "utf8")).toBe("start\nend\nstart\nend\n");
      })
    ));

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
            `await Bun.write(${JSON.stringify(pidFile)}, String(process.pid)); ${body} ${code}`
          );

          const output = yield* usageCommand(bin, {
            env: {},
            timeoutMs: failure === "timeout" ? 600 : 5_000,
            maxBytes: 1024,
          });

          expect(output).toBeNull();

          const pid = Number(readFileSync(pidFile, "utf8"));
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
          { searchPath: root, codexBarSetting: Effect.die("unexpected setting read") },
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

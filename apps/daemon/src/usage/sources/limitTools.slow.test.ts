/** The `usage.planLimitTools` Host Setting over fake CLIs, through the real index and settings (V-29). */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type PlanLimit, UsageStreamItem } from "@polaris/protocol";
import { Effect, Layer, Queue, type Scope, Stream } from "effect";
import { publishFile } from "../../../../../tooling/test/publishFile.ts";
import { hostSettings } from "../../settings/index.ts";
import { lazyUsage } from "../../transport/lazyUsage.ts";
import { UsageIndex } from "../service.ts";
import { limitSourceSettings } from "./settings.ts";
import {
  agyOutput,
  agyUsedIn,
  codexOutput,
  fakeSource,
  printJson,
  publishFileScript,
  sourceSessions,
  waitForFile,
  withSourcePath,
} from "./testing.ts";

const KEY = "usage.planLimitTools";

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect.pipe(Effect.timeout("30 seconds"))));

const lines = (path: string) =>
  existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];

/** A Client's watch, and what it hears. */
const watch = Effect.gen(function* () {
  const index = yield* UsageIndex;
  const heard = yield* Queue.unbounded<UsageStreamItem>();

  yield* index
    .changes(() => true)
    .pipe(
      Stream.runForEach((item) => Queue.offer(heard, item)),
      Effect.forkScoped
    );

  const until = (held: (limits: ReadonlyArray<PlanLimit>) => boolean) =>
    Effect.gen(function* () {
      while (!held(yield* index.planLimits)) yield* Queue.take(heard);
    });

  return { index, until };
});

/** A Host whose agy and CodexBar log each start; agy answers once `gate` exists. */
const host = Effect.gen(function* () {
  const root = yield* withSourcePath;
  const starts = join(root, "starts");
  const pid = join(root, "agy-pid");
  const gate = join(root, "gate");
  const settingsPath = join(root, "host-settings.json");

  const started = (name: string) =>
    `require("node:fs").appendFileSync(${JSON.stringify(starts)}, "${name}\\n");`;

  fakeSource(
    root,
    "agy",
    `${started("agy")}
     ${publishFileScript(pid, "String(process.pid)")}
     while (!require("node:fs").existsSync(${JSON.stringify(gate)})) await Bun.sleep(10);
     ${printJson(agyOutput)}`
  );
  fakeSource(root, "codexbar", `${started("codexbar")} ${printJson(codexOutput())}`);

  const settings = limitSourceSettings(() => settingsPath);
  let passes = 0;

  const limitTools = {
    ...settings.limitTools,
    // Read once as each pass starts.
    enabled: Effect.andThen(
      Effect.sync(() => void passes++),
      settings.limitTools.enabled
    ),
  };

  const usage = lazyUsage(
    { dbPath: join(root, "usage.sqlite"), env: { HOME: root, CODEX_HOME: root } },
    {
      env: agyUsedIn(root),
      fallbackDirs: [],
      ...settings,
      limitTools,
    }
  ).pipe(Layer.provide(sourceSessions));

  return {
    usage,
    pid,
    starts: () => lines(starts),
    answer: () => publishFile(gate, "go"),
    /** New watches until every pass asked for before them is over: passes run one at a time. */
    flush: Effect.gen(function* () {
      for (let asked = 0; asked < 3; asked++) {
        const before = passes;
        yield* watch;

        while (passes === before) yield* Effect.sleep("10 millis");
      }
    }),
    turn: (on: boolean) => hostSettings(settingsPath).set(KEY, on),
  };
});

const fromBoth = (limits: ReadonlyArray<PlanLimit>) =>
  limits.some((l) => l.provider === "antigravity") && limits.some((l) => l.source === "codexbar");

describe.skipIf(process.platform === "win32")("usage.planLimitTools", () => {
  test("off from the start, no tool starts for a watch; on, both are asked at once", () =>
    run(
      Effect.gen(function* () {
        const { usage, starts, answer, turn, flush } = yield* host;
        answer();
        turn(false);

        yield* Effect.gen(function* () {
          const { index, until } = yield* watch;
          yield* index.keepAgyLimits ?? Effect.void;
          yield* flush;
          expect(starts()).toEqual([]);

          turn(true);
          yield* until(fromBoth);
          expect(starts().toSorted()).toEqual(["agy", "codexbar"]);
        }).pipe(Effect.scoped, Effect.provide(usage));
      })
    ));

  test("turned off during a poll, the running tool is stopped, nothing it said is kept, and on resumes", () =>
    run(
      Effect.gen(function* () {
        const { usage, starts, answer, turn, flush, pid } = yield* host;

        yield* Effect.gen(function* () {
          const { index, until } = yield* watch;
          yield* waitForFile(pid);
          turn(false);
          const running = Number(readFileSync(pid, "utf8"));

          const alive = () => {
            try {
              return process.kill(running, 0);
            } catch {
              return false;
            }
          };

          while (alive()) yield* Effect.sleep("10 millis");
          answer();
          yield* flush;
          expect(starts()).toEqual(["agy"]);
          expect(yield* index.planLimits).toEqual([]);

          turn(true);
          yield* until(fromBoth);
          expect(starts().toSorted()).toEqual(["agy", "agy", "codexbar"]);
        }).pipe(Effect.scoped, Effect.provide(usage));
      })
    ));

  test("turned off, the tools' limits leave every Client, and stay gone after a restart", () =>
    run(
      Effect.gen(function* () {
        const { usage, answer, turn } = yield* host;
        answer();

        yield* Effect.gen(function* () {
          const { until } = yield* watch;
          yield* until(fromBoth);
          turn(false);
          yield* until((limits) => limits.length === 0);
        }).pipe(Effect.scoped, Effect.provide(usage));

        turn(true);

        yield* Effect.gen(function* () {
          const { until } = yield* watch;
          yield* until(fromBoth);
        }).pipe(Effect.scoped, Effect.provide(usage));

        // Off while the Daemon is down: its first snapshot already has none of them.
        turn(false);

        const { limits } = yield* Effect.flatMap(
          UsageIndex,
          (index) => index.cachedQuota ?? Effect.die("no quota")
        ).pipe(Effect.provide(usage));

        expect(limits).toEqual([]);
      })
    ));
});

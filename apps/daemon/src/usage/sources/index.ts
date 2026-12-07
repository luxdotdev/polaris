import { delimiter } from "node:path";
import { codexBarEnabled, type PlanLimit } from "@polaris/protocol";
import { Clock, Effect, Queue } from "effect";
import { findExecutable, pathOf, windowsSearch } from "../../platform/executable.ts";
import type { PlanLimitObservation } from "../../services.ts";
import { absolutePath, repositoryEnv } from "../../service/childEnv.ts";

const REFRESH_MS = 5 * 60_000;

const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin"];

type Env = Readonly<Record<string, string | undefined>>;

export interface LimitSourceOptions {
  readonly codexBarSetting: Effect.Effect<boolean | null | undefined>;
  readonly searchPath?: string;
  readonly env?: Env;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

const detect = (options: LimitSourceOptions, env: Env) => {
  const path = absolutePath(options.searchPath ?? [pathOf(env), ...EXTRA_PATH].join(delimiter));

  const find = (program: string) => {
    if (path === "") return null;

    // Bun runs Windows batch shims through a shell; only native binaries qualify.
    return process.platform === "win32"
      ? windowsSearch(program, path, ".EXE;.COM")
      : findExecutable(program, { PATH: path });
  };

  return { agy: find("agy"), codexbar: find("codexbar") };
};

export const startLimitSources = Effect.fnUntraced(function* (
  options: LimitSourceOptions,
  report: (limit: PlanLimit) => Effect.Effect<void>,
  noFiveHour: (reading: PlanLimitObservation) => Effect.Effect<void> = () => Effect.void
) {
  const env = options.env ?? process.env;
  const { agy, codexbar } = detect(options, env);

  if (agy === null && codexbar === null) return { codexbarFound: false, refresh: Effect.void };

  const pending = yield* Queue.dropping<void>(1);

  const refresh = Effect.sync(() => {
    Queue.offerUnsafe(pending, undefined);
  });

  const read = Effect.fnUntraced(function* <A>(
    binary: string,
    decode: (text: string, observedAt: string) => ReadonlyArray<A>
  ) {
    const { usageCommand } = yield* Effect.promise(() => import("./command.ts"));

    const text = yield* usageCommand(binary, {
      ...options,
      env: repositoryEnv(env, {
        XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
        XDG_DATA_HOME: env.XDG_DATA_HOME,
        XDG_CACHE_HOME: env.XDG_CACHE_HOME,
        XDG_STATE_HOME: env.XDG_STATE_HOME,
      }),
    });

    if (text === null) return [];

    return decode(text, new Date(yield* Clock.currentTimeMillis).toISOString());
  });

  const pollAgy = Effect.fnUntraced(function* (binary: string) {
    const { agyLimits } = yield* Effect.promise(() => import("./decode.ts"));
    yield* Effect.forEach(yield* read(binary, agyLimits), report, { discard: true });
  });

  const pollCodexBar = Effect.fnUntraced(function* (binary: string) {
    const { codexBarSnapshots } = yield* Effect.promise(() => import("./decode.ts"));

    for (const batch of yield* read(binary, codexBarSnapshots)) {
      if (batch.noFiveHour !== null) yield* noFiveHour(batch.noFiveHour);
      yield* Effect.forEach(batch.limits, report, { discard: true });
    }
  });

  const pass = Effect.gen(function* () {
    yield* Queue.take(pending);

    if (agy !== null) yield* pollAgy(agy);

    if (codexbar !== null && codexBarEnabled(true, yield* options.codexBarSetting))
      yield* pollCodexBar(codexbar);
  });

  yield* Effect.forkScoped(Effect.forever(pass));
  yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sleep(REFRESH_MS), refresh)));

  return { codexbarFound: codexbar !== null, refresh };
});

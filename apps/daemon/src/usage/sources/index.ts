import { delimiter } from "node:path";
import { codexBarEnabled, type PlanLimit, planLimitKey } from "@polaris/protocol";
import { Clock, Effect, Queue } from "effect";
import { findExecutable, pathOf, windowsSearch } from "../../platform/executable.ts";
import type { PlanLimitObservation } from "../../services.ts";
import { absolutePath, repositoryEnv } from "../../service/childEnv.ts";

import { accountKey, emptyCodexBar, type SourceInventory } from "./cache.ts";

const MIN_REFRESH_NS = 60_000_000_000n;

const REFRESH_MS = 5 * 60_000;

const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin"];

type Env = Readonly<Record<string, string | undefined>>;

const LOCALE_KEYS = new Set([
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_NUMERIC",
  "LC_TIME",
  "LC_COLLATE",
  "LC_MONETARY",
]);

const LOCALE_VALUE =
  /^(?:C|POSIX|[a-z]{2,3}(?:[_-](?:[A-Z]{2}|[0-9]{3}))?)(?:\.[A-Za-z0-9-]{1,16})?(?:@[A-Za-z0-9]{1,16})?$/;

const sourceEnv = (source: Env) => {
  const env = repositoryEnv(source, {
    XDG_CONFIG_HOME: source.XDG_CONFIG_HOME,
    XDG_DATA_HOME: source.XDG_DATA_HOME,
    XDG_CACHE_HOME: source.XDG_CACHE_HOME,
    XDG_STATE_HOME: source.XDG_STATE_HOME,
  });

  for (const [key, value] of Object.entries(env)) {
    if (key === "LANG" || key === "LANGUAGE" || key.startsWith("LC_")) {
      if (!LOCALE_KEYS.has(key) || !LOCALE_VALUE.test(value)) delete env[key];
    }
  }

  return env;
};

export interface LimitSourceOptions {
  readonly codexBarSetting: Effect.Effect<boolean | null | undefined>;
  readonly subscribeCodexBarOff?: (off: () => void) => () => void;
  /** The user turned CodexBar back on: poll it at once, past the rate limit. */
  readonly subscribeCodexBarOn?: (on: () => void) => () => void;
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

const rateLimited = <A, R>(poll: (binary: string) => Effect.Effect<A, never, R>) => {
  let last: bigint | undefined;

  return {
    poll: Effect.fnUntraced(function* (binary: string) {
      const now = yield* Clock.monotonicTimeNanos;

      if (last !== undefined && now - last < MIN_REFRESH_NS) return;
      last = now;
      yield* poll(binary);
    }),
    reset: () => {
      last = undefined;
    },
  };
};

export const startLimitSources = Effect.fnUntraced(function* (
  options: LimitSourceOptions,
  report: (limit: PlanLimit) => Effect.Effect<void>,
  noFiveHour: (reading: PlanLimitObservation) => Effect.Effect<void> = () => Effect.void,
  reconcile: (inventory: SourceInventory) => Effect.Effect<void> = () => Effect.void
) {
  const env = options.env ?? process.env;
  const { agy, codexbar } = detect(options, env);

  let disabledGeneration = 0;

  if (options.subscribeCodexBarOff !== undefined) {
    const off = yield* Queue.dropping<void>(1);

    const stop = options.subscribeCodexBarOff(() => {
      disabledGeneration++;
      Queue.offerUnsafe(off, undefined);
    });

    yield* Effect.addFinalizer(() => Effect.sync(stop));
    yield* Effect.forkScoped(
      Effect.forever(Effect.andThen(Queue.take(off), reconcile(emptyCodexBar)))
    );
  }

  if (agy === null && codexbar === null) return { codexbarFound: false, refresh: Effect.void };

  const pending = yield* Queue.dropping<void>(1);

  const refresh = Effect.sync(() => {
    Queue.offerUnsafe(pending, undefined);
  });

  const read = Effect.fnUntraced(function* <A>(
    binary: string,
    decode: (text: string, observedAt: string) => A | null
  ) {
    const { usageCommand } = yield* Effect.promise(() => import("./command.ts"));

    const text = yield* usageCommand(binary, {
      ...options,
      env: sourceEnv(env),
    });

    if (text === null) return null;

    return decode(text, new Date(yield* Clock.currentTimeMillis).toISOString());
  });

  const agyLimiter = rateLimited(
    Effect.fnUntraced(function* (binary: string) {
      const { agyLimits } = yield* Effect.promise(() => import("./decode.ts"));
      const limits = yield* read(binary, agyLimits);

      if (limits === null) return;
      yield* Effect.forEach(limits, report, { discard: true });
      yield* reconcile({
        ...emptyCodexBar,
        source: "agy",
        keys: new Set(limits.map(planLimitKey)),
      });
    })
  );

  const codexBarLimiter = rateLimited(
    Effect.fnUntraced(function* (binary: string) {
      const generation = disabledGeneration;

      const { codexBarSnapshots, MAX_CODEXBAR_ACCOUNTS, MAX_CODEXBAR_LIMITS } =
        yield* Effect.promise(() => import("./decode.ts"));

      const snapshot = yield* read(binary, codexBarSnapshots);
      const setting = yield* options.codexBarSetting;

      if (snapshot === null || !codexBarEnabled(true, setting) || generation !== disabledGeneration)
        return;
      const keys = new Set<string>();
      const accounts = new Set<string>();
      const uncertainFiveHour = new Set<string>();

      for (const batch of snapshot.accounts) {
        if (generation !== disabledGeneration) return;
        const key = accountKey(batch);
        accounts.add(key);

        if (batch.noFiveHour === null) uncertainFiveHour.add(key);
        else yield* noFiveHour(batch.noFiveHour);

        for (const limit of batch.limits) {
          if (generation !== disabledGeneration) return;
          keys.add(planLimitKey(limit));
          yield* report(limit);
        }
      }

      if (generation !== disabledGeneration) return;
      yield* reconcile({
        source: "codexbar",
        keys,
        accounts,
        uncertainFiveHour,
        unavailable: snapshot.unavailable,
        maxLimits: MAX_CODEXBAR_LIMITS,
        maxAccounts: MAX_CODEXBAR_ACCOUNTS,
      });
    })
  );

  const pass = Effect.gen(function* () {
    yield* Queue.take(pending);

    if (agy !== null) yield* agyLimiter.poll(agy);

    if (codexbar !== null && codexBarEnabled(true, yield* options.codexBarSetting))
      yield* codexBarLimiter.poll(codexbar);
  });

  if (codexbar !== null && options.subscribeCodexBarOn !== undefined) {
    const stop = options.subscribeCodexBarOn(() => {
      codexBarLimiter.reset();
      Queue.offerUnsafe(pending, undefined);
    });

    yield* Effect.addFinalizer(() => Effect.sync(stop));
  }

  yield* Effect.forkScoped(Effect.forever(pass));
  yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sleep(REFRESH_MS), refresh)));

  return { codexbarFound: codexbar !== null, refresh };
});

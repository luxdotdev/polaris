import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { codexBarEnabled, type PlanLimit, planLimitKey } from "@polaris/protocol";
import { Clock, Effect, Latch, Queue } from "effect";
import { agySignedOut, ANTIGRAVITY } from "../../harness/acp/harnesses.ts";
import { harnessBinary } from "../../harness/availability/index.ts";
import { findExecutable, pathOf, windowsSearch } from "../../platform/executable.ts";
import type { PlanLimitObservation } from "../../services.ts";
import { absolutePath, repositoryEnv } from "../../service/childEnv.ts";

import { accountKey, emptyAgy, emptyCodexBar, type SourceInventory } from "./cache.ts";
import { type LimitToolsSetting, toolSwitch } from "./settings.ts";

const MIN_REFRESH_NS = 60_000_000_000n;

const REFRESH_MS = 5 * 60_000;

/** Where Homebrew links CodexBar, for a Daemon whose PATH lacks it. */
const HOMEBREW = process.platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : [];

/** macOS's `admin` group, which Homebrew's directories belong to; its members can `sudo` anyway. */
const ADMIN_GROUP = 80;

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
  /** Off, no program here runs, whoever watches; absent means on. */
  readonly limitTools?: LimitToolsSetting;
  readonly codexBarSetting: Effect.Effect<boolean | null | undefined>;
  readonly subscribeCodexBarOff?: (off: () => void) => () => void;
  /** The user turned CodexBar back on: poll it at once, past the rate limit. */
  readonly subscribeCodexBarOn?: (on: () => void) => () => void;
  readonly searchPath?: string;
  /** Directories off the PATH that CodexBar may also run from when only this user could write there. */
  readonly fallbackDirs?: ReadonlyArray<string>;
  readonly env?: Env;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

/** Whether only root, this user or an administrator could have put `path` there. */
const ownedHere = (path: string) => {
  const { uid, gid, mode } = statSync(path);
  const othersWrite = (mode & 0o002) !== 0 || ((mode & 0o020) !== 0 && gid !== ADMIN_GROUP);

  return (uid === 0 || uid === process.getuid?.()) && !othersWrite;
};

/** `program` in a directory off the PATH, where another account may have planted it (V-21). */
const findTrusted = (program: string, dirs: ReadonlyArray<string>) => {
  for (const dir of dirs) {
    const found = findExecutable(program, { PATH: dir });

    if (found === null) continue;

    try {
      const target = realpathSync(found);

      if ([dir, target, dirname(target)].every(ownedHere)) return found;
    } catch {
      // Gone since it was found.
    }
  }

  return null;
};

/** Bun runs Windows batch shims through a shell; only native binaries qualify. */
const NATIVE = ".EXE;.COM";

const isNative = (binary: string) => process.platform !== "win32" || /\.(?:exe|com)$/i.test(binary);

const detect = (options: LimitSourceOptions, env: Env) => {
  const path = absolutePath(options.searchPath ?? pathOf(env));

  const agy = harnessBinary("antigravity", {
    ...env,
    PATH: path,
    ...(process.platform === "win32" && { PATHEXT: NATIVE }),
  });

  const codexbar = () => {
    if (path === "") return null;

    return process.platform === "win32"
      ? windowsSearch("codexbar", path, NATIVE)
      : findExecutable("codexbar", { PATH: path });
  };

  const fallback = options.fallbackDirs ?? (options.searchPath === undefined ? HOMEBREW : []);

  return {
    agy: agy !== null && isNative(agy) ? agy : null,
    codexbar: codexbar() ?? findTrusted("codexbar", fallback),
  };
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

  const found = agy !== null || codexbar !== null;
  const pending = yield* Queue.dropping<void>(1);
  const due = { agy: false, codexbar: false };

  const request = (...sources: ReadonlyArray<keyof typeof due>) => {
    for (const source of sources) due[source] = true;
    Queue.offerUnsafe(pending, undefined);
  };

  const agyPoll =
    agy === null
      ? null
      : yield* Effect.flatMap(
          Effect.promise(() => import("./heldPoll.ts")),
          ({ heldPoll }) => heldPoll(REFRESH_MS, () => request("agy"))
        );

  const observedNow = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

  // Looked at on each poll: agy creates this directory the first time the user runs it.
  const agyHasRun = () => existsSync(ANTIGRAVITY.configDir(env, env.HOME || homedir()));

  const agyLimiter = rateLimited(
    Effect.fnUntraced(function* (binary: string) {
      const [{ usageAnswer }, { agyLimits }] = yield* Effect.promise(() =>
        Promise.all([import("./command.ts"), import("./decode.ts")])
      );

      const answer = yield* usageAnswer(binary, { ...options, env: sourceEnv(env) });

      if (answer === null) return;

      if (agySignedOut(answer)) {
        yield* agyPoll?.signedOut ?? Effect.void;

        return yield* reconcile(emptyAgy);
      }

      agyPoll?.answered();

      const limits = answer.exitCode === 0 ? agyLimits(answer.stdout, yield* observedNow) : null;

      if (limits === null) return;
      yield* Effect.forEach(limits, report, { discard: true });
      yield* reconcile({ ...emptyAgy, keys: new Set(limits.map(planLimitKey)) });
    })
  );

  const codexBarLimiter = rateLimited(
    Effect.fnUntraced(function* (binary: string) {
      const generation = disabledGeneration;

      const [{ usageCommand }, { codexBarSnapshots, MAX_CODEXBAR_ACCOUNTS, MAX_CODEXBAR_LIMITS }] =
        yield* Effect.promise(() => Promise.all([import("./command.ts"), import("./decode.ts")]));

      const text = yield* usageCommand(binary, { ...options, env: sourceEnv(env) });
      const snapshot = text === null ? null : codexBarSnapshots(text, yield* observedNow);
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

  const running = Latch.makeUnsafe(false);

  const { enabled, whileOn } = yield* toolSwitch(options.limitTools, (on) => {
    if (on) running.openUnsafe();
    else running.closeUnsafe();
    agyPoll?.turn(on);

    if (!on) return request();
    agyLimiter.reset();
    codexBarLimiter.reset();
    request("codexbar");
  });

  if (found) {
    if (yield* enabled) running.openUnsafe();
    else agyPoll?.turn(false);
  }

  const poll = Effect.fnUntraced(function* (now: typeof due) {
    if (now.agy && agy !== null && agyHasRun()) yield* agyLimiter.poll(agy);

    if (now.codexbar && codexbar !== null && codexBarEnabled(true, yield* options.codexBarSetting))
      yield* codexBarLimiter.poll(codexbar);
  });

  const pass = Effect.gen(function* () {
    yield* Queue.take(pending);
    const now = { ...due };
    due.agy = false;
    due.codexbar = false;
    yield* whileOn(poll(now), Effect.andThen(reconcile(emptyAgy), reconcile(emptyCodexBar)));
  });

  if (codexbar !== null && options.subscribeCodexBarOn !== undefined) {
    const stop = options.subscribeCodexBarOn(() => {
      codexBarLimiter.reset();
      request("codexbar");
    });

    yield* Effect.addFinalizer(() => Effect.sync(stop));
  }

  yield* Effect.forkScoped(Effect.forever(pass));

  if (codexbar !== null) {
    const tick = running.await.pipe(
      Effect.andThen(Effect.sleep(REFRESH_MS)),
      Effect.andThen(Effect.sync(() => request("codexbar")))
    );

    yield* Effect.forkScoped(Effect.forever(tick));
  }

  return {
    agyFound: agy !== null,
    codexbarFound: codexbar !== null,
    refresh: found ? Effect.sync(() => request("agy", "codexbar")) : Effect.void,
    /** Polls agy now, and on the timer until the scope closes, while `wanted` says so. */
    holdAgy: (wanted?: () => boolean) => agyPoll?.hold(wanted) ?? Effect.void,
  };
});

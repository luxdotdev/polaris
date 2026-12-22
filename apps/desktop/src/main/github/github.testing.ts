/**
 * Test harness: the GitHub service on the in-process fake, a throwaway userData
 * directory, `SecureStorage` on a test sealer and a TestClock the fake shares.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Clock, Duration, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import {
  createGitHubEnterpriseFake,
  createGitHubFake,
  type GitHubFake,
  type GitHubFakeOptions,
} from "../../../scripts/lib/githubFake/index.ts";
import { type BudgetPolicy, DEFAULT_POLICY } from "./budget.ts";
import { type Sealer, SecureStorage } from "../secure/index.ts";
import { testSealer } from "../secure/secure.testing.ts";
import { GitHub } from "./index.ts";
import { DEFAULT_INTERVALS } from "./poller.ts";
import { legacyTokens } from "./store.ts";

/** The fake GitHub Enterprise Server: `https://ghe.acme.test/api/v3`, `/api/graphql`. */
export const GHE_HOST = "ghe.acme.test";

export interface HarnessOptions {
  readonly fake?: GitHubFakeOptions;
  readonly policy?: BudgetPolicy;
  readonly sealer?: Sealer;
  /** `<userData>/github`; tokens live under `<userData>/secure`, as in the app. */
  readonly dir?: string;
  /** Another harness's fake: a second app on the same GitHub. */
  readonly sharedFake?: GitHubFake;
  readonly mutationGapMs?: number;
}

export interface Network {
  down: Error | null;
  /** While set, every request gets this answer instead, as a captive portal or a failing proxy gives. */
  answer: (() => Response) | null;
  /** While set, requests wait for it before going out; `held` counts those waiting. */
  hold: Promise<void> | null;
  held: number;
}

/** Checks its waiters again on every `changed()`, so a test waits on state and never on time. */
const signal = () => {
  const waiting = new Set<() => void>();

  const next = Effect.callback<void>((resume) => {
    const wake = () => resume(Effect.void);

    waiting.add(wake);

    return Effect.sync(() => waiting.delete(wake));
  });

  return {
    changed: () => {
      const woken = [...waiting];

      waiting.clear();

      for (const wake of woken) wake();
    },
    /** Waits until `ready` holds, and still does once the fibers already woken have run. */
    until: (ready: () => boolean) =>
      Effect.gen(function* () {
        for (;;) {
          while (!ready()) yield* next;
          yield* Effect.yieldNow;

          if (ready()) return;
        }
      }),
  };
};

/** A TestClock that also tells which sleeps are pending, so a test knows a loop has gone quiet. */
const observedClock = (changed: () => void) => {
  const pending = new Set<{ readonly ms: number; readonly until: number }>();
  let current = () => 0;

  const layer = Layer.effect(
    Clock.Clock,
    Effect.map(TestClock.make({ warningDelay: "1 hour" }), (clock) => {
      current = () => clock.currentTimeMillisUnsafe();

      return {
        ...clock,
        sleep: (duration: Duration.Duration) =>
          Effect.suspend(() => {
            const ms = Duration.toMillis(duration);
            const entry = { ms, until: current() + ms };

            pending.add(entry);
            changed();

            return Effect.ensuring(
              clock.sleep(duration),
              Effect.sync(() => pending.delete(entry))
            );
          }),
      };
    })
  );

  return {
    layer,
    /** How long each sleep still to come was asked for, in ms. */
    sleeping: () => [...pending].flatMap((s) => (s.until > current() ? [s.ms] : [])),
  };
};

export const harness = (options: HarnessOptions = {}) => {
  let now = 0;
  const activity = signal();
  const clock = observedClock(activity.changed);
  const fake = options.sharedFake ?? createGitHubFake({ now: () => now, ...options.fake });
  const ghe = createGitHubEnterpriseFake({ now: () => now });
  const dir = options.dir ?? join(mkdtempSync(join(tmpdir(), "polaris-github-")), "github");
  const userData = dirname(dir);

  mkdirSync(dir, { recursive: true });

  const storage = SecureStorage.files({
    dir: join(userData, "secure"),
    sealer: options.sealer ?? testSealer(),
    adopt: [legacyTokens(userData)],
  });

  /** While set, every request rejects with it before reaching a fake, as a dropped network does. */
  const network: Network = { down: null, answer: null, hold: null, held: 0 };

  // github.com's fake at github.test, GHE's at its own host with GHES paths.
  const send = (url: string, init?: RequestInit): Promise<Response> => {
    if (network.down !== null) return Promise.reject(network.down);

    if (network.answer !== null) return Promise.resolve(network.answer());

    return new URL(url).host === GHE_HOST ? ghe.fetch(url, init) : fake.fetch(url, init);
  };

  const layer = GitHub.layer({
    dir,
    fetch: (url, init) => {
      if (network.hold !== null) {
        const hold = network.hold;

        network.held += 1;
        activity.changed();

        return hold.then(() => {
          network.held -= 1;

          return send(url, init);
        });
      }

      return send(url, init);
    },
    endpoints: { web: "https://github.test", api: "https://api.github.test" },
    now: () => now,
    policy: options.policy ?? DEFAULT_POLICY,
    mutationGapMs: options.mutationGapMs ?? 0,
  }).pipe(Layer.provide(storage), Layer.provideMerge(clock.layer));

  /** Moves the TestClock and the fake's clock together. */
  const advance = (ms: number) =>
    Effect.andThen(
      Effect.sync(() => {
        now += ms;
      }),
      TestClock.adjust(ms)
    );

  /** Waits until a fiber sleeps for a time `accepts` takes, and answers how long. */
  const asleep = (accepts: (ms: number) => boolean) =>
    Effect.map(
      activity.until(() => clock.sleeping().some(accepts)),
      () => clock.sleeping().find(accepts) ?? 0
    );

  const run = <A, E>(effect: Effect.Effect<A, E, GitHub>) =>
    Effect.runPromise(effect.pipe(Effect.provide(layer), Effect.scoped));

  return {
    fake,
    ghe,
    network,
    dir,
    /** Where `SecureStorage` keeps an account's sealed tokens. */
    tokenPath: (id: number) => join(userData, "secure", "github", "tokens", `${id}.bin`),
    advance,
    sleeping: clock.sleeping,
    asleep,
    /** The poll loop finished its cycle and waits for the next: nothing it does is in flight. */
    quiet: asleep((ms) => ms === DEFAULT_INTERVALS.focusedMs),
    /** Waits until `count` requests are held back by `network.hold`. */
    requestsHeld: (count: number) => activity.until(() => network.held >= count),
    run,
    cleanup: () => rmSync(userData, { recursive: true, force: true }),
  };
};

/** Waits (on fibers, not time) until `ref` holds a value `holds` accepts. */
export const until = <A>(ref: SubscriptionRef.SubscriptionRef<A>, holds: (value: A) => boolean) =>
  SubscriptionRef.changes(ref).pipe(
    Stream.filter(holds),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption)
  );

/** Signs `login` in, then waits out the poll that sets off, so requests counted from here are the test's. */
export const signInQuietly = (h: ReturnType<typeof harness>, login: string) =>
  Effect.gen(function* () {
    const gh = yield* GitHub;

    yield* signIn(h, login);
    yield* until(gh.pulls, (v) => v.updatedAt !== null);
    yield* h.quiet;
  });

/** Signs `login` in through the device flow on the fake (the GHE fake for `host`). */
export const signIn = (h: ReturnType<typeof harness>, login: string, host?: string) =>
  Effect.gen(function* () {
    const gh = yield* GitHub;
    const started = yield* gh.startSignIn(host);

    (host === GHE_HOST ? h.ghe : h.fake).approveDevice(started.userCode, login);
    yield* h.advance(5000);

    return yield* until(
      gh.accounts,
      (v) => v.signIn === null && v.accounts.some((a) => a.login === login)
    );
  });

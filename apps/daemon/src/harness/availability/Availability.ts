/**
 * Harness availability on this Host, cached: probed on the first ask, again on a refresh or
 * an ask after `STALE_AFTER`. No timers, so an idle Daemon stays idle.
 * A probe that fails or whose callers all left is never cached. A Turn refused for its
 * sign-in marks that Harness signed out until sign-in works again (ENG-1153).
 */
import { driverCapabilities, keptModes } from "../capabilities.ts";
import {
  HARNESS_CATALOGUE,
  HarnessAvailability,
  type HarnessKind,
  HostHarnesses,
} from "@polaris/protocol";
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Match,
  Predicate,
  Stream,
  SubscriptionRef,
} from "effect";
import { isBenchKind } from "../bench/kinds.ts";
import { type ProbeEnv, probeHarness } from "./probe.ts";

/** A report this old may miss a sign-in or an install since, so the next ask probes again. */
export const STALE_AFTER = Duration.minutes(1);

/**
 * `false`: the cached report, at once; a stale one also starts a probe, whose report reaches
 * `changes`. `"when-stale"`: the cached report unless stale, else a new one. `true`: a new one.
 */
export type AvailabilityRefresh = boolean | "when-stale";

export class Availability extends Context.Service<
  Availability,
  {
    readonly get: (refresh: AvailabilityRefresh) => Effect.Effect<HostHarnesses>;
    /** The current report (probing if there is none yet), then each new one. */
    readonly changes: Stream.Stream<HostHarnesses>;
  }
>()("polaris/daemon/harness/Availability") {
  /** Also provides `HarnessSignIn`, which shares its report. */
  static readonly layer = (options: AvailabilityOptions = {}) =>
    Layer.effectContext(
      Effect.map(makeAvailability(options), ({ availability, signIn }) =>
        Context.make(Availability, availability).pipe(Context.add(HarnessSignIn, signIn))
      )
    );
}

/** What Turns say about each Harness's sign-in, folded into `Availability`'s report (ENG-1153). */
export class HarnessSignIn extends Context.Service<
  HarnessSignIn,
  {
    /**
     * A Turn's provider refused this Harness's sign-in: it shows `needs-sign-in` until a Turn
     * completes or a Client refreshes after signing in, and sign-in is probed again now.
     */
    readonly signInRefused: (harness: HarnessKind) => Effect.Effect<void>;
    /**
     * A Turn of this Harness completed: its sign-in works. Forgets a refusal, and probes again
     * when the report still says it needs sign-in; otherwise does nothing.
     */
    readonly signInWorked: (harness: HarnessKind) => Effect.Effect<void>;
    /** A Client's refresh after a sign-in: forgets refused sign-ins, then probes. */
    readonly recheck: Effect.Effect<HostHarnesses>;
  }
>()("polaris/daemon/harness/HarnessSignIn") {}

export interface AvailabilityOptions {
  /** Defaults to the Daemon's environment. */
  readonly env?: ProbeEnv;
  /**
   * Benchmarks: Claude Code and Codex are the scripted bench Harness, ready; the
   * others are probed as usual. Defaults to `POLARIS_BENCH_HARNESS=1`.
   */
  readonly bench?: boolean;
}

const benchReady = (entry: (typeof HARNESS_CATALOGUE)[number]) =>
  Effect.succeed(
    new HarnessAvailability({
      harness: entry.kind,
      status: "ready",
      version: "bench",
      minVersion: entry.minVersion,
      signInKind: null,
      olderThanTested: null,
      detail: null,
      signInArgv: null,
      permissionModes: keptModes(driverCapabilities(entry.kind)),
    })
  );

/** What a Harness whose sign-in a provider refused shows, while its status command says ready. */
export const SIGN_IN_REFUSED = "its sign-in was refused; sign in again";

const signedOut = (entry: HarnessAvailability) =>
  entry.status === "ready"
    ? new HarnessAvailability({
        harness: entry.harness,
        status: "needs-sign-in",
        version: entry.version,
        minVersion: entry.minVersion,
        olderThanTested: entry.olderThanTested,
        signInKind: entry.signInKind,
        detail: SIGN_IN_REFUSED,
        signInArgv: entry.signInArgv,
        permissionModes: entry.permissionModes,
      })
    : entry;

const makeAvailability = Effect.fnUntraced(function* (options: AvailabilityOptions) {
  const env = options.env ?? process.env;
  const bench = options.bench ?? env.POLARIS_BENCH_HARNESS === "1";
  const latest = yield* SubscriptionRef.make<HostHarnesses | null>(null);
  /** The last probe as the Harnesses answered it, before refused sign-ins are applied. */
  let probed: HostHarnesses | null = null;
  const refused = new Set<HarnessKind>();

  const withRefused = (report: HostHarnesses) =>
    new HostHarnesses({
      checkedAt: report.checkedAt,
      harnesses: report.harnesses.map((entry) =>
        refused.has(entry.harness) ? signedOut(entry) : entry
      ),
    });

  const publish = Effect.suspend(() =>
    probed === null ? Effect.void : SubscriptionRef.set(latest, withRefused(probed))
  );

  const probeAll = Effect.gen(function* () {
    const harnesses = yield* Effect.forEach(
      HARNESS_CATALOGUE,
      (entry) => (bench && isBenchKind(entry.kind) ? benchReady(entry) : probeHarness(entry, env)),
      { concurrency: "unbounded" }
    );

    const answered = new HostHarnesses({
      harnesses,
      checkedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    });

    probed = answered;
    const report = withRefused(answered);

    yield* SubscriptionRef.set(latest, report);

    return report;
  });

  // One probe at a time, run in the layer's scope: a caller that goes away (a
  // Client unsubscribing mid-probe) never stops it, and only a report is kept.
  const scope = yield* Effect.scope;
  let inFlight: Deferred.Deferred<HostHarnesses> | null = null;

  const probe = Effect.suspend(() => {
    if (inFlight !== null) return Deferred.await(inFlight);
    const done = Deferred.makeUnsafe<HostHarnesses>();
    inFlight = done;

    return Effect.forkIn(
      probeAll.pipe(
        Effect.exit,
        Effect.flatMap((exit) =>
          Effect.suspend(() => {
            inFlight = null;

            return Deferred.done(done, exit);
          })
        )
      ),
      scope
    ).pipe(Effect.andThen(Deferred.await(done)));
  });

  const isStale = (report: HostHarnesses) =>
    Effect.map(
      Clock.currentTimeMillis,
      (now) => now - Date.parse(report.checkedAt) >= Duration.toMillis(STALE_AFTER)
    );

  // A stale report is still answered at once; the probe it starts runs in the layer's scope.
  const current = Effect.suspend(() => {
    const report = SubscriptionRef.getUnsafe(latest);

    if (report === null) return probe;

    return Effect.flatMap(isStale(report), (stale) =>
      stale ? Effect.as(Effect.forkIn(probe, scope), report) : Effect.succeed(report)
    );
  });

  const unlessStale = Effect.suspend(() => {
    const report = SubscriptionRef.getUnsafe(latest);

    if (report === null) return probe;

    return Effect.flatMap(isStale(report), (stale) => (stale ? probe : Effect.succeed(report)));
  });

  // A refresh wants a probe that started after it: one already running may predate a sign-in.
  const fresh = Effect.suspend(() =>
    inFlight === null ? probe : Deferred.await(inFlight).pipe(Effect.exit, Effect.andThen(probe))
  );

  const availability = Availability.of({
    get: (refresh) =>
      Match.value(refresh).pipe(
        Match.when("when-stale", () => unlessStale),
        Match.when(true, () => fresh),
        Match.orElse(() => current)
      ),
    changes: Stream.unwrap(
      Effect.as(current, SubscriptionRef.changes(latest).pipe(Stream.filter(Predicate.isNotNull)))
    ),
  });

  const signIn = HarnessSignIn.of({
    signInRefused: (harness) =>
      Effect.suspend(() => {
        refused.add(harness);

        return Effect.andThen(publish, Effect.forkIn(fresh, scope));
      }).pipe(Effect.asVoid),
    signInWorked: (harness) =>
      Effect.suspend(() => {
        const wasRefused = refused.delete(harness);

        const probedSignedOut = probed?.harnesses.some(
          (entry) => entry.harness === harness && entry.status === "needs-sign-in"
        );

        if (!wasRefused && probedSignedOut !== true) return Effect.void;

        // Signed in again since the last probe: probe once more for the Harness's own word.
        return Effect.andThen(publish, Effect.forkIn(fresh, scope));
      }).pipe(Effect.asVoid),
    recheck: Effect.suspend(() => {
      refused.clear();

      return fresh;
    }),
  });

  return { availability, signIn };
});

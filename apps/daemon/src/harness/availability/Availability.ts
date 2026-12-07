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
  Fiber,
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

/** Refusals of one Harness probe it at most this often; those in between change nothing more. */
export const REFUSAL_PROBE_COOLDOWN = Duration.seconds(30);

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
     * completes or a Client refreshes after signing in. Only that Harness is probed again, and
     * only when it wasn't already refused and none was probed for a refusal within
     * `REFUSAL_PROBE_COOLDOWN`; no timer runs. Returns once that probe is done.
     */
    readonly signInRefused: (harness: HarnessKind) => Effect.Effect<void>;
    /**
     * A Turn of this Harness completed: its sign-in works. Forgets a refusal, and probes that
     * Harness again (and waits for it) when its own status command last said it needs sign-in.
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
      connectedProviders: null,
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
        connectedProviders: entry.connectedProviders ?? null,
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

  const probingOne = new Set<HarnessKind>();
  const refusalProbedAt = new Map<HarnessKind, number>();

  // One Harness, into the last report; with none yet, the first full probe covers it.
  const probeOne = (harness: HarnessKind) =>
    Effect.suspend(() => {
      const entry = HARNESS_CATALOGUE.find((candidate) => candidate.kind === harness);

      if (entry === undefined || probingOne.has(harness) || probed === null) return Effect.void;

      probingOne.add(harness);

      const answer =
        bench && isBenchKind(entry.kind) ? benchReady(entry) : probeHarness(entry, env);

      return answer.pipe(
        Effect.flatMap((one) =>
          Effect.suspend(() => {
            if (probed === null) return Effect.void;
            probed = new HostHarnesses({
              checkedAt: probed.checkedAt,
              harnesses: probed.harnesses.map((e) => (e.harness === harness ? one : e)),
            });

            return publish;
          })
        ),
        Effect.ensuring(Effect.sync(() => probingOne.delete(harness)))
      );
    });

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

  // Awaited, but run in the layer's scope: a caller that leaves never stops it.
  const probeInScope = (harness: HarnessKind) =>
    Effect.flatMap(Effect.forkIn(probeOne(harness), scope), Fiber.join);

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
      Effect.gen(function* () {
        if (refused.has(harness)) return;
        refused.add(harness);
        yield* publish;
        const now = yield* Clock.currentTimeMillis;
        const last = refusalProbedAt.get(harness);

        if (last !== undefined && now - last < Duration.toMillis(REFUSAL_PROBE_COOLDOWN)) return;
        refusalProbedAt.set(harness, now);
        yield* probeInScope(harness);
      }),
    signInWorked: (harness) =>
      Effect.gen(function* () {
        if (refused.delete(harness)) yield* publish;

        const probedSignedOut = probed?.harnesses.some(
          (entry) => entry.harness === harness && entry.status === "needs-sign-in"
        );

        // Its status command said signed out, yet a Turn just worked: ask it again.
        if (probedSignedOut === true) yield* probeInScope(harness);
      }),
    recheck: Effect.suspend(() => {
      refused.clear();

      return fresh;
    }),
  });

  return { availability, signIn };
});

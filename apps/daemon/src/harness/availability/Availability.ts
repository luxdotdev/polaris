/**
 * Harness availability on this Host, cached: probed on the first authorized ask, again on a refresh or
 * an ask after `STALE_AFTER`. No timers, so an idle Daemon stays idle.
 * Antigravity CLI's usage check finishes after the first report. A Turn refused for its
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
  type Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { isBenchKind } from "../bench/kinds.ts";
import { type ProbeEnv, probeHarness, stageHarnessProbe, type StagedProbe } from "./probe.ts";

/** A report this old may miss a sign-in or an install since, so the next ask probes again. */
export const STALE_AFTER = Duration.minutes(1);

/** Refusals of one Harness probe it at most this often; those in between change nothing more. */
export const REFUSAL_PROBE_COOLDOWN = Duration.seconds(30);

/**
 * `false`: the cached report, at once; a stale one also starts a probe, whose report reaches
 * `changes`. `"when-stale"` waits for a stale probe. `true` waits for the full probe when due.
 * `"cache-only"` always answers from the cache, even when cold or stale. `"without-usage"` is
 * `false` for a Remote Agent: a probe it starts never runs a Harness's usage check (ENG-1290).
 */
export type AvailabilityRefresh = boolean | "when-stale" | "cache-only" | "without-usage";

/** `local` runs version and sign-in checks alone; `usage` also runs the usage checks. */
export type ProbeReach = "local" | "usage";

/** What a probe does with its run. */
interface ProbeRun<Report> {
  /** Answers those who don't wait for the usage checks. */
  readonly answer: (report: Report) => Effect.Effect<void>;
  /**
   * Call once, after `answer`: whether to run the usage checks. `false` ends the run at once, so an
   * ask for them from then on starts its own.
   */
  readonly wantsUsage: () => boolean;
}

interface InFlight<Report> {
  readonly first: Deferred.Deferred<Report>;
  readonly done: Deferred.Deferred<Report>;
  reach: ProbeReach;
}

/**
 * One Harness probe at a time, shared by every ask. A run answers first from the local checks, then
 * settles the usage checks, which only an ask that may start them (never a Remote Agent's) asks for.
 * Modelled in `probeRuns.tear.ts`.
 */
export const createProbeRuns = <Report>(options: {
  /** Runs live here: a caller that leaves never stops one. */
  readonly scope: Scope.Scope;
  /** The least time between two runs of the same reach. */
  readonly intervalNs: bigint;
  /** The report as it is, for an ask within the interval. */
  readonly cached: () => Report;
  readonly probe: (run: ProbeRun<Report>) => Effect.Effect<Report>;
}) => {
  let inFlight: InFlight<Report> | null = null;
  let usageSkipped = false;
  const startedAt: Record<ProbeReach, bigint | undefined> = { local: undefined, usage: undefined };

  const end = (run: InFlight<Report>) => {
    if (inFlight === run) inFlight = null;
  };

  const begin = (reach: ProbeReach, now: bigint) => {
    startedAt.local = now;

    if (reach === "local") return;
    startedAt.usage = now;
    usageSkipped = false;
  };

  const start = Effect.fnUntraced(function* (run: InFlight<Report>) {
    const probing = options.probe({
      answer: (report) => Effect.asVoid(Deferred.succeed(run.first, report)),
      wantsUsage: () => {
        if (run.reach === "usage") return true;
        usageSkipped = true;
        end(run);

        return false;
      },
    });

    yield* Effect.forkIn(
      Effect.flatMap(Effect.exit(probing), (exit) =>
        Effect.gen(function* () {
          end(run);
          yield* Deferred.done(run.first, exit);
          yield* Deferred.done(run.done, exit);
        })
      ),
      options.scope
    );
  });

  /** Joins the run in flight, or starts one when due; waits for its `first` answer or for it all. */
  const ask = Effect.fnUntraced(function* (reach: ProbeReach, until: "first" | "done") {
    const now = yield* Clock.monotonicTimeNanos;

    if (inFlight !== null) {
      if (reach === "usage" && inFlight.reach === "local") {
        inFlight.reach = "usage";
        begin("usage", now);
      }

      return yield* Deferred.await(inFlight[until]);
    }

    const last = startedAt[reach];

    if (last !== undefined && now - last < options.intervalNs) return options.cached();

    const run = {
      first: Deferred.makeUnsafe<Report>(),
      done: Deferred.makeUnsafe<Report>(),
      reach,
    };

    inFlight = run;
    begin(reach, now);
    yield* start(run);

    return yield* Deferred.await(run[until]);
  });

  return {
    ask,
    /** Whether the last run left the usage checks out, so the report lacks them. */
    usageDue: () => usageSkipped,
  };
};

const PROBE_INTERVAL_NS = Duration.toNanosUnsafe(STALE_AFTER);

const unknownReport = new HostHarnesses({
  checkedAt: new Date(0).toISOString(),
  harnesses: HARNESS_CATALOGUE.map(
    (entry) =>
      new HarnessAvailability({
        harness: entry.kind,
        status: "unknown",
        version: null,
        minVersion: entry.minVersion,
        olderThanTested: null,
        signInKind: null,
        connectedProviders: null,
        detail: null,
        signInArgv: null,
        permissionModes: keptModes(driverCapabilities(entry.kind)),
      })
  ),
});

export class Availability extends Context.Service<
  Availability,
  {
    readonly get: (refresh: AvailabilityRefresh) => Effect.Effect<HostHarnesses>;
    /** The cached report, then each new one; never starts a probe. */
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
        signInKind: null,
        connectedProviders: entry.connectedProviders ?? null,
        detail: SIGN_IN_REFUSED,
        signInArgv: entry.signInArgv,
        permissionModes: entry.permissionModes,
      })
    : entry;

const interimRow = ({ report, finish }: StagedProbe, previous: HarnessAvailability | undefined) =>
  finish !== undefined &&
  previous !== undefined &&
  previous.version === report.version &&
  previous.signInArgv?.[0] === report.signInArgv?.[0]
    ? previous
    : report;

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

  const replaceRow = (one: HarnessAvailability) =>
    Effect.suspend(() => {
      if (probed === null) return Effect.void;
      probed = new HostHarnesses({
        checkedAt: probed.checkedAt,
        harnesses: probed.harnesses.map((entry) => (entry.harness === one.harness ? one : entry)),
      });

      return publish;
    });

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
        Effect.flatMap(replaceRow),
        Effect.ensuring(Effect.sync(() => probingOne.delete(harness)))
      );
    });

  const stage = (entry: (typeof HARNESS_CATALOGUE)[number]): Effect.Effect<StagedProbe> =>
    bench && isBenchKind(entry.kind)
      ? Effect.map(benchReady(entry), (report) => ({ report }))
      : stageHarnessProbe(entry, env);

  const probeAll = Effect.fnUntraced(function* (run: ProbeRun<HostHarnesses>) {
    const staged = yield* Effect.forEach(HARNESS_CATALOGUE, stage, { concurrency: "unbounded" });
    const previous = new Map(probed?.harnesses.map((row) => [row.harness, row]));

    const answered = new HostHarnesses({
      harnesses: staged.map((row) => interimRow(row, previous.get(row.report.harness))),
      checkedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    });

    probed = answered;
    const report = withRefused(answered);

    yield* SubscriptionRef.set(latest, report);
    yield* run.answer(report);

    if (!run.wantsUsage()) return report;

    yield* Effect.forEach(
      staged.flatMap(({ finish }) => (finish === undefined ? [] : [finish])),
      (finish) => Effect.flatMap(finish, replaceRow),
      { concurrency: "unbounded", discard: true }
    );

    return SubscriptionRef.getUnsafe(latest) ?? report;
  });

  // A caller leaving never stops the layer's probe.
  const scope = yield* Effect.scope;

  // All Harnesses are staged together, so one interval protects every Harness in the batch.
  const runs = createProbeRuns<HostHarnesses>({
    scope,
    intervalNs: PROBE_INTERVAL_NS,
    cached: () => SubscriptionRef.getUnsafe(latest) ?? unknownReport,
    probe: probeAll,
  });

  const probe = runs.ask("usage", "first");
  const fullProbe = runs.ask("usage", "done");

  // Awaited, but run in the layer's scope: a caller that leaves never stops it.
  const probeInScope = (harness: HarnessKind) =>
    Effect.flatMap(Effect.forkIn(probeOne(harness), scope), Fiber.join);

  /** Too old, or a Remote Agent's probe left out the usage checks this ask may run. */
  const isDue = (report: HostHarnesses, reach: ProbeReach) =>
    Effect.map(
      Clock.currentTimeMillis,
      (now) =>
        now - Date.parse(report.checkedAt) >= Duration.toMillis(STALE_AFTER) ||
        (reach === "usage" && runs.usageDue())
    );

  // A stale report is still answered at once; the probe it starts runs in the layer's scope.
  const current = (reach: ProbeReach) =>
    Effect.suspend(() => {
      const report = SubscriptionRef.getUnsafe(latest);
      const ask = runs.ask(reach, "first");

      if (report === null) return ask;

      return Effect.flatMap(isDue(report, reach), (due) =>
        due ? Effect.as(Effect.forkIn(ask, scope), report) : Effect.succeed(report)
      );
    });

  const unlessStale = Effect.suspend(() => {
    const report = SubscriptionRef.getUnsafe(latest);

    if (report === null) return probe;

    return Effect.flatMap(isDue(report, "usage"), (due) => (due ? probe : Effect.succeed(report)));
  });

  const cached = Effect.sync(() => SubscriptionRef.getUnsafe(latest) ?? unknownReport);

  const availability = Availability.of({
    get: (refresh) =>
      Match.value(refresh).pipe(
        Match.when("when-stale", () => unlessStale),
        Match.when("cache-only", () => cached),
        Match.when(true, () => fullProbe),
        Match.when("without-usage", () => current("local")),
        Match.orElse(() => current("usage"))
      ),
    changes: SubscriptionRef.changes(latest).pipe(Stream.map((report) => report ?? unknownReport)),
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
    recheck: Effect.gen(function* () {
      if (refused.size > 0) {
        refused.clear();
        yield* publish;
      }

      return yield* fullProbe;
    }),
  });

  return { availability, signIn };
});

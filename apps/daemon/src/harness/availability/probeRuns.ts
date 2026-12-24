/**
 * One Harness probe at a time, shared by every ask. A run answers first from the local checks, then
 * settles the usage checks, which only an ask that may start them (never a Remote Agent's) asks for.
 */
import { Clock, Deferred, Effect, type Scope } from "effect";

/** `local` runs version and sign-in checks alone; `usage` also runs the usage checks. */
export type ProbeReach = "local" | "usage";

/** What a probe does with its run. */
export interface ProbeRun<Report> {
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

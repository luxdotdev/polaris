/**
 * Live `DaemonTelemetrySource` backed by `EventStore` and D1's pure hourly rollup fold
 * (ADR 0142, ENG-1383). Imports neither `@polaris/telemetry/report` nor the rollup
 * accumulator until consent allows collection and a rollup-relevant event arrives.
 */
import { existsSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { type HostHarnesses, type SessionId, TelemetryInstallationId } from "@polaris/protocol";
import type { ResolvedConsent, TelemetryChannel } from "@polaris/telemetry/consent";
import { Effect, Exit, Fiber, Layer, Option, Predicate, Schema, Scope, Stream } from "effect";
import { Availability } from "../harness/availability/index.ts";
import { polarisHome } from "../paths.ts";
import { VERSION } from "../service/platform.ts";
import { EventStore, type LiveItem } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { daemonTelemetryBuild } from "./consent/index.ts";
import type { RollupAccumulator } from "./rollup/accumulator.ts";
import { ROLLUP_EVENT_TYPE_SET, type ReportMetadata } from "./rollup/types.ts";
import { DaemonTelemetrySource, type HourlyReportDraft } from "./send/index.ts";

const PLACEHOLDER_ID = TelemetryInstallationId.make("0".repeat(32));

const MAX_HARNESS_ENTRIES = 16;

const isRollupLiveItem = (item: LiveItem): boolean =>
  Predicate.isTagged(item, "Event") && ROLLUP_EVENT_TYPE_SET.has(item.envelope.event._tag);

export interface CollectorOptions {
  readonly version?: string;
  readonly channel?: TelemetryChannel;
  /** Path to `usage.sqlite` for token breakdown overlays; `null` skips reading disk. */
  readonly usageDbPath?: string | null;
}

const seedConstellations = (
  acc: RollupAccumulator,
  model: ReadModel,
  overrides: Map<SessionId, "constellation-worker" | "loop-sweep">
): void => {
  for (const [cid, record] of model.constellations) {
    const sweepTasks = new Set<string>();

    for (const task of record.graph.tasks) {
      if (task.sweep == null) continue;
      sweepTasks.add(task.id);
      acc.seedSweepTask(cid, task.id);
    }

    for (const attempt of record.graph.attempts) {
      const kind = sweepTasks.has(attempt.taskId) ? "loop-sweep" : "constellation-worker";

      if (kind === "loop-sweep" || !overrides.has(attempt.sessionId))
        overrides.set(attempt.sessionId, kind);
    }
  }
};

const seedSweeps = (
  model: ReadModel,
  overrides: Map<SessionId, "constellation-worker" | "loop-sweep">
): void => {
  if (model.vulnerabilities === undefined) return;

  for (const book of model.vulnerabilities.values()) {
    for (const sweep of book.sweeps.values()) {
      if (sweep.sessionId === null) continue;

      if (sweep.pairing != null || sweep.loopOrigin != null) {
        overrides.set(sweep.sessionId, "loop-sweep");
      }
    }
  }
};

const seedModel = (acc: RollupAccumulator, model: ReadModel): void => {
  const overrides = new Map<SessionId, "constellation-worker" | "loop-sweep">();
  seedConstellations(acc, model, overrides);
  seedSweeps(model, overrides);

  for (const record of model.sessions.values()) {
    acc.seedSession(record.session, overrides.get(record.session.id));
  }
};

const buildMetadata = async (
  version: string,
  channel: TelemetryChannel,
  cachedHarnesses: HostHarnesses | null
): Promise<ReportMetadata | null> => {
  const telemetry = await import("@polaris/telemetry/report");
  const appVersion = Schema.decodeUnknownOption(telemetry.AppVersion)(version);

  const os = Schema.decodeUnknownOption(telemetry.TelemetryOs)(
    process.platform === "win32" ? "windows" : process.platform
  );

  const arch = Schema.decodeUnknownOption(telemetry.TelemetryArch)(process.arch);

  if (Option.isNone(appVersion) || Option.isNone(os) || Option.isNone(arch)) return null;

  const decodeHarnessVersion = Schema.decodeUnknownOption(telemetry.HarnessVersion);

  const harnesses: Array<{
    readonly harness: ReturnType<typeof telemetry.normalizeTelemetryHarness>;
    readonly version: string;
  }> = [];

  for (const entry of cachedHarnesses?.harnesses ?? []) {
    if (harnesses.length >= MAX_HARNESS_ENTRIES || entry.version === null) continue;
    const harness = telemetry.normalizeTelemetryHarness(entry.harness);

    if (harness === "custom") {
      harnesses.push({ harness, version: "" });
      continue;
    }

    const parsed = decodeHarnessVersion(entry.version);

    if (Option.isSome(parsed)) harnesses.push({ harness, version: parsed.value });
  }

  return {
    installationId: PLACEHOLDER_ID,
    channel,
    appVersion: appVersion.value,
    origin: "live",
    environment: {
      os: os.value,
      arch: arch.value,
      performanceClass: telemetry.performanceClass({
        cores: availableParallelism(),
        memGB: totalmem() / 2 ** 30,
      }),
      harnesses,
    },
  };
};

const overlayUsageBuckets = async (
  acc: RollupAccumulator,
  usageDbPath: string | null,
  sinceHour: string,
  untilHour: string
): Promise<void> => {
  if (usageDbPath === null || !existsSync(usageDbPath)) return;

  try {
    const { iterateUsageSqliteBuckets } = await import("./rollup/sqliteReader.ts");

    for (const bucket of iterateUsageSqliteBuckets(usageDbPath, { sinceHour, untilHour })) {
      acc.applyUsageBucket(bucket);
    }
  } catch {
    // Missing or unmigrated usage.sqlite must never block telemetry collection.
  }
};

interface ActiveSubscription {
  readonly scope: Scope.Closeable;
  readonly fiber: Fiber.Fiber<void>;
}

const makeCollector = (options: CollectorOptions) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const availability = Option.getOrUndefined(yield* Effect.serviceOption(Availability));
    const context = yield* Effect.context<never>();
    const runFork = Effect.runForkWith(context);
    const runSync = Effect.runSyncWith(context);
    const version = options.version ?? VERSION;
    const channel = options.channel ?? daemonTelemetryBuild(version).channel;

    const usageDbPath =
      options.usageDbPath === undefined ? join(polarisHome(), "usage.sqlite") : options.usageDbPath;

    let active: ActiveSubscription | null = null;
    let accumulator: RollupAccumulator | null = null;
    let loading: Promise<RollupAccumulator> | null = null;
    let initialModel: ReadModel | null = null;
    let generation = 0;
    let queuedSequence = 0;
    let processedSequence = 0;
    const waiters = new Set<() => void>();

    const notifyWaiters = () => {
      if (processedSequence < queuedSequence) return;

      for (const resolve of waiters) resolve();
      waiters.clear();
    };

    const waitUntilDrained = (): Promise<void> => {
      if (processedSequence >= queuedSequence) return Promise.resolve();

      return new Promise<void>((resolve) => {
        waiters.add(resolve);
      });
    };

    const ensureAccumulator = (gen: number): Promise<RollupAccumulator | null> => {
      if (gen !== generation) return Promise.resolve(null);

      if (accumulator !== null) return Promise.resolve(accumulator);

      if (loading !== null) return loading.then((acc) => (gen === generation ? acc : null));
      const snapshot = initialModel;

      loading = import("./rollup/accumulator.ts").then(({ createRollupAccumulator }) => {
        const freshHost =
          snapshot === null || (snapshot.workspaces.size === 0 && snapshot.sessions.size === 0);

        const created = createRollupAccumulator({ fromBeginning: freshHost });

        if (snapshot !== null && !freshHost) seedModel(created, snapshot);

        if (gen === generation) accumulator = created;
        loading = null;

        return created;
      });

      return loading.then((acc) => (gen === generation ? acc : null));
    };

    const stop = () => {
      generation += 1;
      const current = active;
      active = null;
      accumulator = null;
      loading = null;
      initialModel = null;
      processedSequence = queuedSequence;
      notifyWaiters();

      if (current !== null) {
        current.fiber.interruptUnsafe();
        void Effect.runPromise(Scope.close(current.scope, Exit.void));
      }
    };

    const subscribeLoop = (
      initialStream: Stream.Stream<LiveItem>,
      subScope: Scope.Closeable,
      gen: number,
      filter: (item: LiveItem) => boolean
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        let currentStream = initialStream;

        while (gen === generation) {
          yield* Stream.runForEach(currentStream, (item) =>
            Effect.promise(async () => {
              if (!Predicate.isTagged(item, "Event") || gen !== generation) return;
              const acc = await ensureAccumulator(gen);

              if (acc !== null && gen === generation) acc.step(item.envelope);

              if (item.envelope.sequence > processedSequence)
                processedSequence = item.envelope.sequence;
              notifyWaiters();
            })
          );

          // A dropped subscriber's stream ends cleanly; settle any queued watermark before resuming.
          processedSequence = queuedSequence;
          notifyWaiters();

          if (gen !== generation) break;
          currentStream = yield* store
            .subscribe({ filter, includeConstellation: true })
            .pipe(Effect.provideService(Scope.Scope, subScope));
        }
      }).pipe(Effect.ignore);

    const start = () => {
      if (active !== null) return;
      const gen = ++generation;
      const subScope = runSync(Scope.make());

      const filter = (item: LiveItem): boolean => {
        if (!isRollupLiveItem(item) || !Predicate.isTagged(item, "Event")) return false;

        if (item.envelope.sequence > queuedSequence) queuedSequence = item.envelope.sequence;

        return true;
      };

      // Subscribe synchronously before reading the snapshot so no committed event is missed.
      const stream = runSync(
        store
          .subscribe({ filter, includeConstellation: true })
          .pipe(Effect.provideService(Scope.Scope, subScope))
      );

      initialModel = runSync(store.model);

      const fiber = runFork(subscribeLoop(stream, subScope, gen, filter));
      active = { scope: subScope, fiber };
    };

    yield* Effect.addFinalizer(() => Effect.sync(stop));

    const collect = (
      now: number,
      consent: ResolvedConsent
    ): Effect.Effect<ReadonlyArray<HourlyReportDraft>> =>
      Effect.gen(function* () {
        if (!consent.collect) return [];

        yield* Effect.promise(waitUntilDrained);

        const acc = accumulator;

        if (acc === null) return [];

        const { toUtcHour } = yield* Effect.promise(() => import("@polaris/telemetry/report"));
        const currentHour = toUtcHour(now);
        const completed = acc.hours().filter((hour) => hour < currentHour);

        if (completed.length === 0) return [];

        const cachedHarnesses =
          availability === undefined ? null : yield* availability.get("cache-only");

        const meta = yield* Effect.promise(() => buildMetadata(version, channel, cachedHarnesses));

        if (meta === null) return [];

        yield* Effect.promise(() =>
          overlayUsageBuckets(acc, usageDbPath, completed[0]!, currentHour)
        );

        return acc
          .drainCompletedHours(currentHour, meta)
          .map(({ installationId: _id, ...draft }) => draft);
      });

    return DaemonTelemetrySource.of({
      collect,
      consentChanged: (consent) => {
        if (consent.collect) start();
        else stop();
      },
    });
  });

/** Scoped live `DaemonTelemetrySource` layer wired over `EventStore` and optional `Availability`. */
export const daemonTelemetrySourceLayer = (options: CollectorOptions = {}) =>
  Layer.effect(DaemonTelemetrySource, makeCollector(options));

export const DaemonTelemetrySourceLive = daemonTelemetrySourceLayer();

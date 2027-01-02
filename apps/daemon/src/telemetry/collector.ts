/**
 * Live `DaemonTelemetrySource` backed by `EventStore` and D1's pure hourly rollup fold
 * (ADR 0142, ENG-1383). Imports neither `@polaris/telemetry/report` nor the rollup
 * accumulator until consent allows collection and a rollup-relevant event arrives.
 */
import { existsSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import {
  type EventEnvelope,
  type HostHarnesses,
  type SessionId,
  TelemetryInstallationId,
} from "@polaris/protocol";
import type { ResolvedConsent, TelemetryChannel } from "@polaris/telemetry/consent";
import {
  Clock,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Schedule,
  Schema,
  Scope,
  Stream,
} from "effect";
import { Availability } from "../harness/availability/index.ts";
import { polarisHome } from "../paths.ts";
import { VERSION } from "../service/platform.ts";
import { EventStore, type LiveItem } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { daemonTelemetryBuild } from "./consent/index.ts";
import type { RollupAccumulator } from "./rollup/accumulator.ts";
import { ROLLUP_EVENT_TYPES, ROLLUP_EVENT_TYPE_SET, type ReportMetadata } from "./rollup/types.ts";
import type { LoadServedModels } from "./servedModels.ts";
import { DaemonTelemetrySource, type HourlyReportDraft } from "./send/index.ts";

const sqliteReaderUnavailable = () => null;

const PLACEHOLDER_ID = TelemetryInstallationId.make("0".repeat(32));

const MAX_HARNESS_ENTRIES = 16;

const REPLAY_BATCH_SEQUENCES = 1000;

const HOUR_MS = 3_600_000;

const hourStart = (at: number) => Math.floor(at / HOUR_MS) * HOUR_MS;

export interface CollectorOptions {
  readonly version?: string;
  readonly channel?: TelemetryChannel;
  /** Path to `usage.sqlite` for token breakdown overlays; `null` skips reading disk. */
  readonly usageDbPath?: string | null;
  /** The served Model list; without it, Models fold by this build alone. */
  readonly servedModels?: LoadServedModels | undefined;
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

const loadUsageOverlay = async (usageDbPath: string | null) => {
  if (usageDbPath === null || !existsSync(usageDbPath)) return null;
  const reader = await import("./rollup/sqliteReader.ts").catch(sqliteReaderUnavailable);

  if (reader === null) return null;

  return (
    acc: RollupAccumulator,
    sinceHour: string,
    untilHour: string,
    excludedHours: ReadonlySet<number>
  ): void => {
    try {
      for (const bucket of reader.iterateUsageSqliteBuckets(usageDbPath, {
        sinceHour,
        untilHour,
      })) {
        if (!excludedHours.has(Date.parse(bucket.hour))) acc.applyUsageBucket(bucket);
      }
    } catch {
      // Missing or unmigrated usage.sqlite must never block telemetry collection.
    }
  };
};

interface Subscription {
  readonly scope: Scope.Closeable;
  readonly stream: Stream.Stream<LiveItem>;
}

interface ActiveSubscription {
  readonly scope: Scope.Closeable;
  readonly fiber: Fiber.Fiber<void>;
}

const makeCollector = (options: CollectorOptions) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const clock = yield* Clock.Clock;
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
    let initialModel: ReadModel | null = null;
    let generation = 0;
    let queuedSequence = 0;
    let processedSequence = 0;
    let consent: ResolvedConsent | null = null;
    let errorsAfter = 0;
    let overlaySince = 0;
    const excludedOverlayHours = new Set<number>();
    const waiters = new Set<() => void>();

    const releaseWaiters = () => {
      for (const resolve of waiters) resolve();
      waiters.clear();
    };

    const advance = (sequence: number) => {
      processedSequence = sequence;

      if (processedSequence >= queuedSequence) releaseWaiters();
    };

    const waitUntilDrained = (): Promise<void> => {
      if (processedSequence >= queuedSequence) return Promise.resolve();

      return new Promise<void>(function waitForDrain(resolve) {
        waiters.add(resolve);
      });
    };

    const stop = () => {
      generation += 1;
      const current = active;
      active = null;
      accumulator = null;
      initialModel = null;
      excludedOverlayHours.clear();
      releaseWaiters();

      if (current !== null) {
        current.fiber.interruptUnsafe();
        void Effect.runPromise(Scope.close(current.scope, Exit.void));
      }
    };

    const apply = Effect.fnUntraced(function* (envelope: EventEnvelope, gen: number) {
      if (gen !== generation || envelope.sequence <= processedSequence) return;

      if (accumulator === null) {
        const { createRollupAccumulator } = yield* Effect.promise(
          () => import("./rollup/accumulator.ts")
        );

        const served = yield* Effect.promise(
          () => options.servedModels?.() ?? Promise.resolve(undefined)
        );

        if (gen !== generation) return;
        const snapshot = initialModel;

        const freshHost =
          snapshot === null || (snapshot.workspaces.size === 0 && snapshot.sessions.size === 0);

        accumulator = createRollupAccumulator({
          fromBeginning: freshHost,
          requireTurnStart: true,
          servedModels: served?.current,
        });

        if (snapshot !== null && !freshHost) seedModel(accumulator, snapshot);

        initialModel = null;
      }

      accumulator.step(
        envelope,
        consent?.tiers.crashReports === true && envelope.sequence > errorsAfter
      );
      advance(envelope.sequence);
    });

    const subscribe = Effect.fnUntraced(function* (parent: Scope.Closeable, gen: number) {
      const scope = yield* Scope.fork(parent);

      const filter = (item: LiveItem): boolean => {
        if (gen !== generation || !Predicate.isTagged(item, "Event")) return false;

        if (!ROLLUP_EVENT_TYPE_SET.has(item.envelope.event._tag)) return false;
        queuedSequence = Math.max(queuedSequence, item.envelope.sequence);

        return true;
      };

      const stream = yield* store
        .subscribe({ filter, includeConstellation: true })
        .pipe(Effect.provideService(Scope.Scope, scope));

      return { scope, stream };
    });

    const replay = Effect.fnUntraced(function* (gen: number) {
      const { sequence: cut } = yield* store.model;
      queuedSequence = Math.max(queuedSequence, cut);

      while (gen === generation && processedSequence < cut) {
        const upTo = Math.min(processedSequence + REPLAY_BATCH_SEQUENCES, cut);

        const events = yield* store
          .readEvents({
            after: processedSequence,
            upTo,
            sessionId: null,
            eventTypes: ROLLUP_EVENT_TYPES,
            includeAllStreams: true,
          })
          .pipe(Effect.retry(Schedule.spaced("1 minute")), Effect.orDie);

        yield* Effect.forEach(events, (envelope) => apply(envelope, gen), { discard: true });

        if (gen === generation) advance(upTo);
      }
    });

    const subscribeLoop = Effect.fnUntraced(function* (
      initial: Subscription,
      parent: Scope.Closeable,
      gen: number
    ) {
      let current = initial;

      while (gen === generation) {
        yield* Stream.runForEach(current.stream, (item) =>
          Predicate.isTagged(item, "Event") ? apply(item.envelope, gen) : Effect.void
        );
        yield* Scope.close(current.scope, Exit.void);

        if (gen !== generation) break;
        // Buffer new events first; replay to the cut, then skip duplicates in the buffer.
        current = yield* subscribe(parent, gen);
        yield* replay(gen);
      }
    });

    const start = (hour: number) => {
      const gen = ++generation;
      const subScope = runSync(Scope.make());
      // Subscribe before taking the snapshot, without yielding across the consent boundary.
      const subscription = runSync(subscribe(subScope, gen));
      initialModel = runSync(store.model);
      queuedSequence = initialModel.sequence;
      processedSequence = initialModel.sequence;
      errorsAfter = initialModel.sequence;
      // The first hour may contain Usage recorded before the Daemon started or consent was given.
      overlaySince = hour + HOUR_MS;
      const fiber = runFork(subscribeLoop(subscription, subScope, gen));
      active = { scope: subScope, fiber };
    };

    const consentChanged = (next: ResolvedConsent) => {
      const previous = consent;
      consent = next;

      if (!next.tiers.usageMetrics) {
        if (active !== null) stop();

        return;
      }

      const hour = hourStart(clock.currentTimeMillisUnsafe());

      if (active === null) return start(hour);

      if (previous?.tiers.crashReports !== next.tiers.crashReports) {
        errorsAfter = runSync(store.model).sequence;
        accumulator?.clearErrors();
        excludedOverlayHours.add(hour);
      }

      if (previous?.tiers.cpuProfiles !== next.tiers.cpuProfiles || previous.send !== next.send)
        excludedOverlayHours.add(hour);
    };

    yield* Effect.addFinalizer(() => Effect.sync(stop));

    const collect = Effect.fnUntraced(function* (now: number, requested: ResolvedConsent) {
      if (active === null || !requested.tiers.usageMetrics) return [];
      const gen = generation;
      yield* Effect.promise(waitUntilDrained);

      const acc = accumulator;

      if (gen !== generation || acc === null) return [];
      const { toUtcHour } = yield* Effect.promise(() => import("@polaris/telemetry/report"));
      const currentHour = toUtcHour(now);
      const [first] = acc.hours();

      if (first === undefined || first >= currentHour) return [];

      const cachedHarnesses =
        availability === undefined ? null : yield* availability.get("cache-only");

      const meta = yield* Effect.promise(() => buildMetadata(version, channel, cachedHarnesses));
      const overlay = yield* Effect.promise(() => loadUsageOverlay(usageDbPath));

      if (gen !== generation || meta === null) return [];

      const sinceHour = toUtcHour(Math.max(Date.parse(first), overlaySince));

      if (sinceHour < currentHour) overlay?.(acc, sinceHour, currentHour, excludedOverlayHours);
      overlaySince = Math.max(overlaySince, hourStart(now));

      for (const hour of excludedOverlayHours) {
        if (hour < overlaySince) excludedOverlayHours.delete(hour);
      }

      return acc
        .drainCompletedHours(currentHour, meta)
        .map(({ installationId: _id, ...draft }): HourlyReportDraft => draft);
    });

    const reset = () => {
      stop();

      if (consent?.tiers.usageMetrics) start(hourStart(clock.currentTimeMillisUnsafe()));
    };

    return DaemonTelemetrySource.of({ collect, consentChanged, reset });
  });

/** Scoped live `DaemonTelemetrySource` layer wired over `EventStore` and optional `Availability`. */
export const daemonTelemetrySourceLayer = (options: CollectorOptions = {}) =>
  Layer.effect(DaemonTelemetrySource, makeCollector(options));

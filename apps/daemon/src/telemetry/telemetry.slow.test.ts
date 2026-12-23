import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  Command,
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  PRODUCT_TELEMETRY_SETTING_KEY,
  ReplyStats,
  SessionId,
  SessionPlacement,
  TelemetryRpcs,
  TurnItem,
  type Workspace,
} from "@polaris/protocol";
import {
  bucketIndex,
  checkPlausible,
  decodeSignedTelemetryEnvelope,
  HISTOGRAM_SPECS,
  InstallationIdentityPublic,
  TELEMETRY_INGEST_URL,
  TELEMETRY_REGISTER_URL,
  verifyEnvelope,
  verifyIdentity,
} from "@polaris/telemetry";
import { Clock, Deferred, Duration, Effect, Layer, Schema } from "effect";
import { RpcTest } from "effect/rpc";
import { Engine } from "../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "../engine/testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { TelemetryRpcHandlers } from "../rpc/telemetry.ts";
import { hostSettings } from "../settings/index.ts";
import { EventStore } from "../store/EventStore.ts";
import { openUsageDb } from "../usage/db.ts";
import { daemonTelemetrySourceLayer } from "./collector.ts";
import { daemonTelemetryLayer, firstTelemetryDelay } from "./send/index.ts";

const START_MS = Date.parse("2026-12-01T12:10:00.000Z");

const VERSION = "0.14.0";

const DISMISSED = {
  ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  noticeDismissedAt: "2026-12-01T12:00:00.000Z",
};

const DISABLED = {
  ...DISMISSED,
  explicit: true,
  usageMetrics: false,
  crashReports: false,
  cpuProfiles: false,
};

const startFakeIngest = () => {
  const registrationPath = new URL(TELEMETRY_REGISTER_URL).pathname;
  const reportsPath = new URL(TELEMETRY_INGEST_URL).pathname;
  const registrations: Array<InstallationIdentityPublic> = [];
  const received: Array<ReturnType<typeof decodeSignedTelemetryEnvelope>> = [];

  const decodeRegistration = Schema.decodeUnknownSync(InstallationIdentityPublic, {
    onExcessProperty: "error",
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;

      if (request.method !== "POST") return new Response(null, { status: 405 });
      const payload = await request.json();

      if (path === registrationPath) {
        const registration = decodeRegistration(payload);

        if (!verifyIdentity(registration)) return new Response(null, { status: 422 });
        registrations.push(registration);

        return new Response(null, { status: 204 });
      }

      if (path !== reportsPath) return new Response(null, { status: 404 });

      if (!verifyEnvelope(payload)) return new Response(null, { status: 401 });
      received.push(decodeSignedTelemetryEnvelope(payload));

      return new Response(null, { status: 204 });
    },
  });

  return {
    registrations,
    received,
    registrationUrl: new URL(registrationPath, server.url).href,
    reportUrl: new URL(reportsPath, server.url).href,
    close: () => server.stop(true),
  };
};

const makeControlledClock = (
  initialMs: number,
  jitterMs: number,
  releaseFirstTick: Deferred.Deferred<void>,
  secondSleepReached: Deferred.Deferred<void>,
  firstSleepCanceled?: Deferred.Deferred<void>
) => {
  let now = initialMs;
  let firstTickReleased = false;
  const expectedFirstDelay = firstTelemetryDelay(initialMs, jitterMs);

  const nanos = () => BigInt(now) * 1_000_000n;

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => now,
    currentTimeMillis: Effect.sync(() => now),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: nanos,
    monotonicTimeNanos: Effect.sync(nanos),
    sleep: (duration) => {
      const delay = Duration.toMillis(duration);

      // Short sleeps (e.g. waitFor polling) run on real timers; only telemetry's schedule advances.
      if (delay < 60_000) {
        return Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, delay)));
      }

      if (!firstTickReleased && delay === expectedFirstDelay) {
        return Deferred.await(releaseFirstTick).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              firstTickReleased = true;
              now += delay;
            })
          ),
          Effect.onInterrupt(() =>
            firstSleepCanceled === undefined
              ? Effect.void
              : Deferred.succeed(firstSleepCanceled, undefined)
          )
        );
      }

      if (firstTickReleased && delay === 3_600_000) {
        return Deferred.succeed(secondSleepReached, undefined).pipe(Effect.andThen(Effect.never));
      }

      // Unrelated Daemon hourly fibers (e.g. auto-archive) stay parked during the test.
      return Effect.never;
    },
  };

  return {
    clock,
    now: () => now,
    advanceBy: (ms: number) => {
      now += ms;
    },
  };
};

describe("Daemon Product Telemetry end-to-end", () => {
  test("fake Harness Turn through real Engine, EventStore, collector, and sender reaches fake ingest as a verified Report", async () => {
    const root = tempDir();
    const stateDbPath = join(root, "state.sqlite");
    const usageDbPath = join(root, "usage.sqlite");
    const settingsPath = join(root, "host-settings.json");
    const queuePath = join(root, "telemetry", "reports.json");

    hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, DISMISSED);
    const server = startFakeIngest();

    const driver = makeFakeDriver("claude", {
      onTurn: (input) => [
        HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt }),
        HarnessEvent.ItemCompleted({
          turnId: input.turnId,
          item: TurnItem.cases.AssistantMessage.make({
            id: `msg-${input.turnId}`,
            text: "Telemetry wiring verified.",
            stats: new ReplyStats({
              outputTokens: 420,
              latencyMs: 350,
              durationMs: 2_000,
            }),
          }),
        }),
        HarnessEvent.TurnEnded({
          turnId: input.turnId,
          status: "completed",
          error: null,
        }),
      ],
    });

    const fakes = makeFakes();
    const baseEngine = engineLayer({ filename: stateDbPath, fakes, drivers: [driver] });

    const telemetryLayer = TelemetryRpcHandlers.pipe(
      Layer.provide(
        daemonTelemetryLayer({
          queuePath,
          settingsPath,
          env: {},
          build: { channel: "stable", isDevelopment: false },
          version: VERSION,
          jitterMs: 13_000,
          registrationUrl: server.registrationUrl,
          reportUrl: server.reportUrl,
        }).pipe(
          Layer.provide(
            daemonTelemetrySourceLayer({
              version: VERSION,
              channel: "stable",
              usageDbPath,
            })
          )
        )
      ),
      Layer.provideMerge(baseEngine)
    );

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const releaseFirstTick = yield* Deferred.make<void>();
            const secondSleepReached = yield* Deferred.make<void>();

            const controlled = makeControlledClock(
              START_MS,
              13_000,
              releaseFirstTick,
              secondSleepReached
            );

            yield* Effect.gen(function* () {
              const engine = yield* Engine;
              const store = yield* EventStore;
              const rpc = yield* RpcTest.makeClient(TelemetryRpcs);
              const repo = fakeRepo();
              const sessionId = SessionId.make("s-e2e-telemetry");

              yield* engine.dispatch({
                commandId: cid(),
                command: Command.cases.RegisterWorkspace.make({ path: repo, name: "wire-e2e" }),
                deviceLabel: "MacStudio",
              });

              const model = yield* waitFor((m) =>
                [...m.workspaces.values()].some((w) => w.path === repo)
              );

              const workspace: Workspace = [...model.workspaces.values()].find(
                (w) => w.path === repo
              )!;

              yield* engine.dispatch({
                commandId: cid(),
                command: Command.cases.StartSession.make({
                  sessionId,
                  workspaceId: workspace.id,
                  harness: "claude",
                  placement: SessionPlacement.cases.InPlace.make({}),
                  permissionMode: "supervised",
                  model: "claude-opus-5-5",
                  effort: null,
                  prompt: "Run a Turn for Product Telemetry",
                  attachments: [],
                }),
                deviceLabel: "MacStudio",
              });

              yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle");

              // Seed usage.sqlite for this Polaris session so input/cache token overlays are verified too.
              const cursor = (yield* store.model).sessions.get(sessionId)?.session.harnessCursor;

              if (cursor !== null && cursor !== undefined) {
                const db = openUsageDb(usageDbPath);

                try {
                  const hourMs = Date.parse("2026-12-01T12:00:00.000Z");

                  db.query(
                    "INSERT INTO session_map (harness, native, session_id) VALUES (?, ?, ?)"
                  ).run("claude", cursor, sessionId);

                  db.query(
                    `INSERT INTO usage (hour, harness, model, native, input, cache_read, cache_write, output, reasoning, cache_write_1h)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                  ).run(hourMs, "claude", "claude-opus-5-5", cursor, 1_250, 3_000, 500, 420, 0, 0);
                } finally {
                  db.close();
                }
              }

              // Nothing sent before the UTC hour boundary + jitter.
              expect(server.registrations).toEqual([]);
              expect(server.received).toEqual([]);

              // Advance past 13:00:13Z and wait for the sender to complete its first tick.
              yield* Deferred.succeed(releaseFirstTick, undefined);
              yield* Deferred.await(secondSleepReached);

              expect(server.registrations).toHaveLength(1);
              expect(server.received).toHaveLength(1);

              const envelope = server.received[0]!;
              expect(envelope.identity.installationId).toBe(
                server.registrations[0]!.installationId
              );
              expect(checkPlausible(envelope.report, { now: controlled.now() }).ok).toBe(true);
              expect(envelope.report.kind).toBe("hourly");

              if (envelope.report.kind !== "hourly") {
                throw new Error("expected an hourly report");
              }

              expect(envelope.report.hour).toBe("2026-12-01T12:00:00Z");
              expect(envelope.report.origin).toBe("live");
              expect(envelope.report.usage).toHaveLength(1);
              expect(envelope.report.usage[0]).toMatchObject({
                harness: "claude",
                model: "claude-opus-5-5",
                sessionStart: "interactive",
                turns: 1,
                outputTokens: 420,
                generationMs: 2_000,
              });

              if (cursor !== null && cursor !== undefined) {
                expect(envelope.report.usage[0]).toMatchObject({
                  inputTokens: 1_250,
                  cacheReadTokens: 3_000,
                  cacheWriteTokens: 500,
                });
              }

              const ttftIdx = bucketIndex(HISTOGRAM_SPECS.ttftMs.bounds, 350);
              const tpsIdx = bucketIndex(HISTOGRAM_SPECS.tokensPerSec.bounds, 210);

              if (ttftIdx === null || tpsIdx === null) throw new Error("expected valid buckets");
              expect(envelope.report.histograms.ttftMs?.counts[ttftIdx]).toBe(1);
              expect(envelope.report.histograms.tokensPerSec?.counts[tpsIdx]).toBe(1);
              expect(
                envelope.report.histograms.turnDurationMs?.counts.reduce((sum, n) => sum + n, 0)
              ).toBe(1);

              expect(yield* rpc["telemetry.status"]({})).toMatchObject({
                state: "sending",
                queuedReports: 0,
                lastReportHour: "2026-12-01T12:00:00Z",
              });
              expect(yield* rpc["telemetry.lastReport"]({})).toMatchObject({
                hour: "2026-12-01T12:00:00Z",
                sentAt: new Date(controlled.now()).toISOString(),
              });
            }).pipe(
              Effect.provide(telemetryLayer),
              Effect.provideService(Clock.Clock, controlled.clock)
            );
          })
        )
      );
    } finally {
      await server.close();
    }
  }, 20_000);

  const verifyOptOut = async (reenabled: boolean) => {
    const root = tempDir();
    const stateDbPath = join(root, "state.sqlite");
    const settingsPath = join(root, "host-settings.json");
    const queuePath = join(root, "telemetry", "reports.json");

    const settings = hostSettings(settingsPath);
    settings.set(PRODUCT_TELEMETRY_SETTING_KEY, DISMISSED);
    const server = startFakeIngest();

    const driver = makeFakeDriver("claude", {
      onTurn: (input) => [
        HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt }),
        HarnessEvent.ItemCompleted({
          turnId: input.turnId,
          item: TurnItem.cases.AssistantMessage.make({
            id: `msg-${input.turnId}`,
            text: "Will be discarded.",
            stats: new ReplyStats({ outputTokens: 180, latencyMs: 200, durationMs: 1_000 }),
          }),
        }),
        HarnessEvent.TurnEnded({ turnId: input.turnId, status: "completed", error: null }),
      ],
    });

    const fakes = makeFakes();
    const baseEngine = engineLayer({ filename: stateDbPath, fakes, drivers: [driver] });

    const telemetryLayer = TelemetryRpcHandlers.pipe(
      Layer.provide(
        daemonTelemetryLayer({
          queuePath,
          settingsPath,
          env: {},
          build: { channel: "stable", isDevelopment: false },
          version: VERSION,
          jitterMs: 13_000,
          registrationUrl: server.registrationUrl,
          reportUrl: server.reportUrl,
        }).pipe(
          Layer.provide(
            daemonTelemetrySourceLayer({
              version: VERSION,
              channel: "stable",
              usageDbPath: null,
            })
          )
        )
      ),
      Layer.provideMerge(baseEngine)
    );

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const releaseFirstTick = yield* Deferred.make<void>();
            const secondSleepReached = yield* Deferred.make<void>();
            const firstSleepCanceled = yield* Deferred.make<void>();

            const controlled = makeControlledClock(
              START_MS,
              13_000,
              releaseFirstTick,
              secondSleepReached,
              firstSleepCanceled
            );

            yield* Effect.gen(function* () {
              const engine = yield* Engine;
              const repo = fakeRepo();

              yield* engine.dispatch({
                commandId: cid(),
                command: Command.cases.RegisterWorkspace.make({ path: repo, name: "optout-e2e" }),
                deviceLabel: "MacStudio",
              });

              const model = yield* waitFor((m) =>
                [...m.workspaces.values()].some((w) => w.path === repo)
              );

              const workspace: Workspace = [...model.workspaces.values()].find(
                (w) => w.path === repo
              )!;

              const runTurn = Effect.fnUntraced(function* (sessionId: SessionId) {
                yield* engine.dispatch({
                  commandId: cid(),
                  command: Command.cases.StartSession.make({
                    sessionId,
                    workspaceId: workspace.id,
                    harness: "claude",
                    placement: SessionPlacement.cases.InPlace.make({}),
                    permissionMode: "supervised",
                    model: "claude-opus-5-5",
                    effort: null,
                    prompt: "Run a Turn before the telemetry tick",
                    attachments: [],
                  }),
                  deviceLabel: "MacStudio",
                });
                yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle");
              });

              yield* runTurn(SessionId.make("s-before-optout"));
              settings.set(PRODUCT_TELEMETRY_SETTING_KEY, {
                ...DISABLED,
                crashReports: reenabled,
              });

              yield* Deferred.await(firstSleepCanceled);

              if (reenabled) {
                yield* runTurn(SessionId.make("s-during-optout"));
                settings.set(PRODUCT_TELEMETRY_SETTING_KEY, DISMISSED);
                yield* Deferred.succeed(releaseFirstTick, undefined);
                yield* Deferred.await(secondSleepReached);
              } else {
                controlled.advanceBy(3_600_000);
                yield* Deferred.succeed(releaseFirstTick, undefined);
              }
            }).pipe(
              Effect.provide(telemetryLayer),
              Effect.provideService(Clock.Clock, controlled.clock)
            );
          })
        )
      );

      // The scope has closed, so no tick is left that could still send.
      expect(server.registrations).toHaveLength(reenabled ? 1 : 0);
      expect(server.received.map(({ report }) => report.kind)).toEqual(
        reenabled ? ["heartbeat"] : []
      );
    } finally {
      await server.close();
    }
  };

  test(
    "opting out mid-hour cancels the scheduled tick and sends nothing",
    () => verifyOptOut(false),
    20_000
  );

  test(
    "re-enabling Usage Metrics with Crash Reports still on sends a heartbeat, not earlier Usage",
    () => verifyOptOut(true),
    20_000
  );
});

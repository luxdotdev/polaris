import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  CommandId,
  DomainEvent,
  ReplyStats,
  SessionId,
  PRODUCT_TELEMETRY_SETTING_KEY,
  TelemetryInstallationId,
  TurnId,
  TurnItem,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { ServedModel } from "@polaris/telemetry/report";
import { resolveConsent } from "@polaris/telemetry/consent";
import { identityFiles } from "@polaris/telemetry/send";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { tempDir } from "../platform/tempDir.testing.ts";
import { EventStore, StoreConfig } from "../store/EventStore.ts";
import { openUsageDb } from "../usage/db.ts";
import { daemonTelemetrySourceLayer } from "./collector.ts";
import type { LoadServedModels } from "./servedModels.ts";
import { makeSession, makeTurn } from "./rollup/rollup.testing.ts";
import { hostSettings } from "../settings/index.ts";
import { DaemonTelemetry, DaemonTelemetrySource, daemonTelemetryLayer } from "./send/index.ts";

const build = { channel: "stable" as const, isDevelopment: false };

const offConsent = resolveConsent(
  {
    usageMetrics: false,
    crashReports: false,
    cpuProfiles: false,
    explicit: true,
    noticeDismissedAt: "2026-12-09T09:00:00Z",
  },
  {},
  build
);

const sendingConsent = resolveConsent(
  {
    usageMetrics: true,
    crashReports: true,
    cpuProfiles: false,
    explicit: false,
    noticeDismissedAt: "2026-12-09T09:00:00Z",
  },
  {},
  build
);

const makeWorkspace = (registeredAt: string) =>
  new Workspace({
    id: WorkspaceId.make("ws-1"),
    path: "/tmp/repo",
    name: "repo",
    isGitRepo: true,
    worktreeRoot: "/tmp/repo.worktrees",
    hidden: false,
    registeredAt,
  });

const commitEvents = (
  store: EventStore["Service"],
  key: string,
  events: ReadonlyArray<DomainEvent>
) =>
  store.commit({
    commandId: CommandId.make(key),
    decide: () => Effect.succeed(events),
  });

const sendingWith = (usageMetrics: boolean, crashReports: boolean) =>
  resolveConsent(
    {
      usageMetrics,
      crashReports,
      cpuProfiles: false,
      explicit: true,
      noticeDismissedAt: "2026-12-09T09:00:00Z",
    },
    {},
    build
  );

const at = (time: string) => Date.parse(`2026-12-09T${time}:00Z`);

const sessionId = SessionId.make("telemetry-session");

const setupSession = (store: EventStore["Service"], model: string | null = "gpt-6.2-sol") =>
  commitEvents(store, "setup", [
    DomainEvent.cases.WorkspaceRegistered.make({
      workspace: makeWorkspace("2026-12-09T09:00:00Z"),
    }),
    DomainEvent.cases.SessionCreated.make({
      session: makeSession(sessionId, { harness: "codex", model }),
    }),
  ]);

const turnEvents = (
  key: string,
  time: string,
  outputTokens: number,
  model: string | null = "gpt-6.2-sol"
) => {
  const turnId = TurnId.make(key);
  const startedAt = new Date(at(time)).toISOString();
  const endedAt = new Date(at(time) + 2_000).toISOString();

  return [
    DomainEvent.cases.TurnStarted.make({
      turn: makeTurn(sessionId, turnId, { startedAt, model }),
    }),
    DomainEvent.cases.TurnItemCompleted.make({
      sessionId,
      turnId,
      subagentId: null,
      item: TurnItem.cases.AssistantMessage.make({
        id: key,
        text: "done",
        stats: new ReplyStats({ outputTokens, latencyMs: 250, durationMs: 1_000 }),
      }),
    }),
    DomainEvent.cases.TurnEnded.make({
      turn: makeTurn(sessionId, turnId, {
        startedAt,
        endedAt,
        status: "completed",
        model,
      }),
    }),
  ] as const;
};

const collectorLayer = (
  usageDbPath: string | null = null,
  subscriberCapacity = 4096,
  servedModels?: LoadServedModels
) =>
  daemonTelemetrySourceLayer({
    version: "0.14.0",
    channel: "stable",
    usageDbPath,
    servedModels,
  }).pipe(
    Layer.provideMerge(
      EventStore.layerSqlite(":memory:").pipe(
        Layer.provide(Layer.succeed(StoreConfig)({ subscriberCapacity }))
      )
    ),
    Layer.provideMerge(TestClock.layer())
  );

const insertOverlay = (path: string, hours: ReadonlyArray<string>) => {
  using db = openUsageDb(path);
  db.run("INSERT INTO session_map VALUES ('codex', 'native', ?)", [sessionId]);

  for (const hour of hours) {
    db.run(
      `INSERT INTO usage (harness, native, ts, hour, model, input, cache_read, cache_write, output, reasoning)
       VALUES ('codex', 'native', ?, ?, 'gpt-6.2-sol', 800, 100, 50, 900, 0)`,
      [at(hour), at(hour)]
    );
  }
};

describe("live DaemonTelemetrySource collector", () => {
  test("a Model on the served list is reported by name, and a private one isn't (ADR 0172)", async () => {
    const sol = ServedModel.make("gpt-9-sol");

    const load: LoadServedModels = async () => ({
      current: () => new Map([[sol, sol]]),
      refresh: async () => {},
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const source = yield* DaemonTelemetrySource;
        yield* TestClock.setTime(at("10:00"));
        source.consentChanged?.(sendingConsent);
        yield* setupSession(store);
        yield* commitEvents(store, "served", turnEvents("served", "10:05", 31, "gpt-9-sol-high"));
        yield* commitEvents(store, "private", turnEvents("private", "10:10", 7, "acme-tune-3"));
        const [report] = yield* source.collect(at("11:00"), sendingConsent);

        expect(report?.usage.map(({ model }) => model).sort()).toEqual(["custom", sol]);
      }).pipe(Effect.scoped, Effect.provide(collectorLayer(null, 4096, load)))
    );
  });

  test("identity reset discards unsent Usage Metrics and skips the reset hour's SQLite overlay", async () => {
    const root = tempDir();
    const usageDbPath = join(root, "usage.sqlite");
    const settingsPath = join(root, "host-settings.json");
    insertOverlay(usageDbPath, ["11:00", "12:00"]);
    hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, {
      usageMetrics: true,
      crashReports: true,
      cpuProfiles: false,
      explicit: true,
      noticeDismissedAt: "2026-12-09T09:00:00Z",
    });
    const installationId = TelemetryInstallationId.make("1".repeat(32));

    const sender = daemonTelemetryLayer({
      queuePath: join(root, "reports.json"),
      settingsPath,
      env: {},
      build,
      version: "0.14.0",
      jitterMs: 50 * 60_000,
      identity: {
        ...identityFiles(root, () => at("11:10")),
        reset: async () => ({
          ids: [
            {
              processKind: "daemon",
              installationId,
              createdAt: new Date(at("11:10")).toISOString(),
            },
          ],
        }),
      },
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* TestClock.setTime(at("10:00"));
        yield* setupSession(store);

        yield* Effect.gen(function* () {
          const telemetry = yield* DaemonTelemetry;
          const source = yield* DaemonTelemetrySource;
          yield* commitEvents(store, "before", turnEvents("before", "10:05", 31));
          // Fold the pre-reset Turn without draining it or advancing the sender's hourly clock.
          yield* source.collect(at("10:10"), sendingConsent);
          yield* TestClock.setTime(at("11:10"));
          const ids = yield* telemetry.resetInstallationIds;
          expect(ids.ids[0]?.installationId).toBe(installationId);
          yield* commitEvents(store, "after", turnEvents("after", "11:20", 13));
          yield* commitEvents(store, "full", turnEvents("full", "12:20", 17));

          const drafts = yield* source.collect(at("13:05"), sendingConsent);
          expect(drafts.map((d) => [d.hour, d.usage[0]?.outputTokens])).toEqual([
            ["2026-12-09T11:00:00Z", 13],
            ["2026-12-09T12:00:00Z", 900],
          ]);
        }).pipe(Effect.provide(sender));
      }).pipe(Effect.provide(collectorLayer(usageDbPath)))
    );
  });
  test("usage opt-out stops collection even with Crash Reports on, and re-enable only reports new Turns", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const source = yield* DaemonTelemetrySource;
        const crashOnly = sendingWith(false, true);
        yield* TestClock.setTime(at("10:00"));
        yield* setupSession(store);
        source.consentChanged?.(sendingConsent);
        yield* commitEvents(store, "before", turnEvents("before", "10:05", 31));

        yield* TestClock.setTime(at("10:10"));
        source.consentChanged?.(crashOnly);
        const whileOff = yield* store.subscriberCount;
        yield* commitEvents(store, "off", turnEvents("off", "10:12", 59));
        const [started, reply, ended] = turnEvents("crossing-boundary", "10:15", 71);
        yield* commitEvents(store, "cross-start", [started]);

        yield* TestClock.setTime(at("10:16"));
        source.consentChanged?.(sendingConsent);
        yield* commitEvents(store, "cross-end", [reply, ended]);
        yield* commitEvents(store, "after", turnEvents("after", "10:18", 13));

        const drafts = yield* source.collect(at("11:05"), sendingConsent);
        expect(drafts.map((d) => d.usage)).toMatchObject([[{ turns: 1, outputTokens: 13 }]]);
        expect(whileOff).toBe(0);
      }).pipe(Effect.provide(collectorLayer()))
    );
  });

  test("Crash Reports changes remove old and off-period errors but keep Usage Metrics", async () => {
    const fail = (store: EventStore["Service"], key: string, reason: string) =>
      commitEvents(store, key, [
        DomainEvent.cases.SessionStateChanged.make({ sessionId, state: "failed", reason }),
      ]);

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const source = yield* DaemonTelemetrySource;
        yield* TestClock.setTime(at("10:00"));
        yield* setupSession(store);
        source.consentChanged?.(sendingConsent);
        yield* commitEvents(store, "turn", turnEvents("turn", "10:01", 20));
        yield* fail(store, "old", "timeout");
        // Wait for this hour's counters to be folded, but don't drain the incomplete hour.
        yield* source.collect(at("10:05"), sendingConsent);
        source.consentChanged?.(sendingWith(true, false));
        yield* fail(store, "off", "protocol error");
        source.consentChanged?.(sendingConsent);
        yield* fail(store, "new", "rate limit");

        const drafts = yield* source.collect(at("11:05"), sendingConsent);
        expect(drafts.map((d) => ({ errors: d.errors, turns: d.usage[0]?.turns }))).toEqual([
          { errors: [{ tag: "harness-rate-limited", count: 1 }], turns: 1 },
        ]);
      }).pipe(Effect.provide(collectorLayer()))
    );
  });

  test("usage.sqlite overlays skip consent-transition hours but still apply to fully consented hours", async () => {
    const path = join(tempDir(), "usage.sqlite");
    insertOverlay(path, ["10:00", "11:00", "12:00"]);

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const source = yield* DaemonTelemetrySource;
        yield* TestClock.setTime(at("09:30"));
        yield* setupSession(store, null);
        source.consentChanged?.(sendingWith(false, true));
        yield* TestClock.setTime(at("10:20"));
        source.consentChanged?.(sendingConsent);
        yield* commitEvents(store, "partial", turnEvents("partial", "10:25", 7, null));
        yield* TestClock.setTime(at("11:20"));
        source.consentChanged?.(sendingWith(true, false));
        yield* commitEvents(store, "changed", turnEvents("changed", "11:25", 11, null));
        yield* TestClock.setTime(at("12:20"));
        yield* commitEvents(store, "full", turnEvents("full", "12:25", 19, null));

        const drafts = yield* source.collect(at("13:05"), sendingWith(true, false));
        expect(
          drafts.map((d) => [
            d.hour,
            d.usage[0]?.model,
            d.usage[0]?.inputTokens,
            d.usage[0]?.outputTokens,
          ])
        ).toEqual([
          ["2026-12-09T10:00:00Z", "custom", 0, 7],
          ["2026-12-09T11:00:00Z", "custom", 0, 11],
          ["2026-12-09T12:00:00Z", "gpt-6.2-sol", 800, 900],
        ]);
      }).pipe(Effect.provide(collectorLayer(path)))
    );
  });

  test("replays dropped events from the real EventStore before draining and continues live", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const source = yield* DaemonTelemetrySource;
        yield* TestClock.setTime(at("10:00"));
        yield* setupSession(store);
        yield* commitEvents(store, "pre-consent", turnEvents("pre-consent", "10:01", 100));
        source.consentChanged?.(sendingConsent);
        yield* commitEvents(store, "overflow", turnEvents("overflow", "10:05", 41));
        expect(yield* store.subscriberCount).toBe(0);
        const replayed = yield* source.collect(at("11:05"), sendingConsent);
        expect(replayed.map((d) => d.usage)).toMatchObject([[{ turns: 1, outputTokens: 41 }]]);
        expect(yield* store.subscriberCount).toBe(1);

        for (const [i, event] of turnEvents("live", "11:15", 9).entries()) {
          yield* commitEvents(store, `live-${i}`, [event]);
          yield* source.collect(at("11:30"), sendingConsent);
        }

        const live = yield* source.collect(at("12:05"), sendingConsent);
        expect(live.map((d) => d.usage)).toMatchObject([[{ turns: 1, outputTokens: 9 }]]);
      }).pipe(Effect.provide(collectorLayer(null, 1)))
    );
  });
  test("does not subscribe when consent is off; unsubscribes and discards in-memory drafts on opt-out", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const source = yield* DaemonTelemetrySource;
        yield* TestClock.setTime(at("09:00"));

        expect(yield* store.subscriberCount).toBe(0);
        source.consentChanged?.(offConsent);
        expect(yield* store.subscriberCount).toBe(0);

        source.consentChanged?.(sendingConsent);
        expect(yield* store.subscriberCount).toBe(1);
        yield* setupSession(store);
        yield* commitEvents(store, "previous-hour", turnEvents("previous-hour", "09:05", 31));
        yield* TestClock.setTime(at("10:10"));
        yield* commitEvents(store, "current-hour", turnEvents("current-hour", "10:05", 150));

        // Collect waits for both commits to be folded but only drains the completed hour.
        const sent = yield* source.collect(at("10:10"), sendingConsent);
        expect(sent.map((draft) => [draft.hour, draft.usage[0]?.outputTokens])).toEqual([
          ["2026-12-09T09:00:00Z", 31],
        ]);

        source.consentChanged?.(offConsent);
        expect(yield* store.subscriberCount).toBe(0);
        source.consentChanged?.(sendingConsent);
        expect(yield* store.subscriberCount).toBe(1);

        yield* TestClock.setTime(at("11:05"));
        expect(yield* source.collect(at("11:05"), sendingConsent)).toEqual([]);
      }).pipe(Effect.provide(collectorLayer()))
    );
  });

  test("returns no drafts when idle so the sender produces the daily heartbeat", async () => {
    const layer = daemonTelemetrySourceLayer({
      version: "0.14.0",
      channel: "stable",
      usageDbPath: null,
    }).pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")));

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const source = yield* DaemonTelemetrySource;
          source.consentChanged?.(sendingConsent);

          const drafts = yield* source.collect(
            Date.parse("2026-12-09T11:05:00.000Z"),
            sendingConsent
          );

          expect(drafts).toEqual([]);
        }).pipe(Effect.provide(layer))
      )
    );
  });

  test("attributes Turns on a pre-existing Dormant session seeded from EventStore.model without duplicate onboarding milestones", async () => {
    const layer = daemonTelemetrySourceLayer({
      version: "0.14.0",
      channel: "stable",
      usageDbPath: null,
    }).pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")));

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* EventStore;
          const source = yield* DaemonTelemetrySource;
          const sid = SessionId.make("s-dormant");
          const tid = TurnId.make("t-resumed");

          // Pre-existing Workspace and Session committed before the collector starts.
          yield* commitEvents(store, "cmd-pre-ws", [
            DomainEvent.cases.WorkspaceRegistered.make({
              workspace: makeWorkspace("2026-12-08T10:00:00.000Z"),
            }),
          ]);

          yield* commitEvents(store, "cmd-pre-session", [
            DomainEvent.cases.SessionCreated.make({
              session: makeSession(sid, { harness: "codex", model: "gpt-6.2-sol" }),
            }),
          ]);

          source.consentChanged?.(sendingConsent);

          yield* commitEvents(store, "cmd-resumed-turn", [
            DomainEvent.cases.TurnStarted.make({
              turn: makeTurn(sid, tid, {
                model: "gpt-6.2-sol",
                startedAt: "2026-12-09T10:15:00.000Z",
              }),
            }),
            DomainEvent.cases.TurnItemCompleted.make({
              sessionId: sid,
              turnId: tid,
              subagentId: null,
              item: TurnItem.cases.AssistantMessage.make({
                id: "m-resumed",
                text: "resumed reply",
                stats: new ReplyStats({ outputTokens: 240, latencyMs: 300, durationMs: 2_000 }),
              }),
            }),
            DomainEvent.cases.TurnEnded.make({
              turn: makeTurn(sid, tid, {
                model: "gpt-6.2-sol",
                status: "completed",
                startedAt: "2026-12-09T10:15:00.000Z",
                endedAt: "2026-12-09T10:15:04.000Z",
              }),
            }),
          ]);

          const drafts = yield* source.collect(
            Date.parse("2026-12-09T11:05:00.000Z"),
            sendingConsent
          );

          expect(drafts).toHaveLength(1);
          expect(drafts[0]).toMatchObject({
            kind: "hourly",
            hour: "2026-12-09T10:00:00Z",
            onboarding: [],
            usage: [
              {
                harness: "codex",
                model: "gpt-6.2-sol",
                sessionStart: "interactive",
                turns: 1,
                outputTokens: 240,
                generationMs: 2_000,
              },
            ],
          });
        }).pipe(Effect.provide(layer))
      )
    );
  });

  test.each(["native", "Windows"])(
    "defers the collector while locked off, and keeps crypto and rollups out of idle and held queuing (%s cache paths)",
    (cachePaths) => {
      const dir = tempDir();

      const script = String.raw`
      const { win32 } = await import("node:path");
      await import("./src/transport/serve.ts");
      const { Effect, Layer } = await import("effect");
      const { EventStore } = await import("./src/store/EventStore.ts");
      const { DaemonTelemetry, DaemonTelemetryLive, daemonTelemetryLayer } = await import("./src/telemetry/send/index.ts");
      const { resolveConsent } = await import("@polaris/telemetry/consent");
      const cacheKeys = () => {
        const cachePaths = ${JSON.stringify(cachePaths)};
        const paths = Object.keys(require.cache);
        const probePaths = cachePaths === "Windows" ? paths.map((path) => win32.normalize(path)) : paths;
        return probePaths.map((path) => path.replaceAll("\\", "/"));
      };
      const collectorLoaded = () => cacheKeys().some((k) => k.endsWith("/telemetry/collector.ts"));

      const afterLockedOff = await Effect.runPromise(
        Effect.gen(function* () {
          const telemetry = yield* DaemonTelemetry;
          const { state, reason, lockedOff } = yield* telemetry.status;
          return { state, reason, lockedOff, collector: collectorLoaded() };
        }).pipe(Effect.provide(DaemonTelemetryLive.pipe(Layer.provide(EventStore.layerSqlite(":memory:")))))
      );
      const { daemonTelemetrySourceLayer } = await import("./src/telemetry/collector.ts");
      const collectorAfterImport = collectorLoaded();

      const loaded = () => {
        const keys = cacheKeys();
        return {
          noble: keys.filter((k) => k.includes("@noble")).length,
          rollupAcc: keys.some((k) => k.endsWith("/telemetry/rollup/accumulator.ts")),
          delivery: keys.some((k) => k.endsWith("/telemetry/send/delivery.ts")),
        };
      };

      const afterImports = loaded();

      const layer = daemonTelemetryLayer({
        queuePath: ${JSON.stringify(join(dir, "reports.json"))},
        settingsPath: ${JSON.stringify(join(dir, "host-settings.json"))},
        env: {},
        build: { channel: "stable", isDevelopment: false },
        version: "0.14.0",
        jitterMs: 60_000,
      }).pipe(
        Layer.provide(daemonTelemetrySourceLayer({ version: "0.14.0", channel: "stable", usageDbPath: null })),
        Layer.provide(EventStore.layerSqlite(":memory:"))
      );

      let afterIdleRpcs;
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const telemetry = yield* DaemonTelemetry;
            yield* telemetry.status;
            yield* telemetry.lastReport(true);
            yield* telemetry.installationIds;
            afterIdleRpcs = loaded();
          }).pipe(Effect.provide(layer))
        )
      );

      // Even a held tick queuing a heartbeat must not load @noble crypto or rollup accumulator.
      const { createDelivery } = await import("./src/telemetry/send/delivery.ts");
      const heldConsent = resolveConsent(null, {}, { channel: "stable", isDevelopment: false });
      const delivery = createDelivery(
        { queuePath: ${JSON.stringify(join(dir, "held-reports.json"))}, now: () => Date.parse("2026-12-09T12:05:00Z") },
        heldConsent
      );
      const { heartbeatReport } = await import("./src/telemetry/send/heartbeat.ts");
      await delivery.tick({
        collect: async (at) => {
          const hb = heartbeatReport("0.14.0", "stable", at);
          return hb === null ? [] : [hb];
        },
      });
      const afterHeldTick = loaded();

      console.log(JSON.stringify({ afterLockedOff, collectorAfterImport, afterImports, afterIdleRpcs, afterHeldTick, queued: delivery.status().queuedReports }));
    `;

      const proc = Bun.spawnSync(["bun", "-e", script], {
        cwd: join(import.meta.dir, "../.."),
        env: { ...process.env, POLARIS_HOME: dir, DO_NOT_TRACK: "", POLARIS_TELEMETRY: "0" },
        stderr: "pipe",
        stdout: "pipe",
      });

      expect(proc.exitCode).toBe(0);

      const LoadSnapshot = Schema.Struct({
        noble: Schema.Number,
        rollupAcc: Schema.Boolean,
        delivery: Schema.Boolean,
      });

      const ProbeOutput = Schema.fromJsonString(
        Schema.Struct({
          afterLockedOff: Schema.Struct({
            state: Schema.String,
            reason: Schema.NullOr(Schema.String),
            lockedOff: Schema.Boolean,
            collector: Schema.Boolean,
          }),
          collectorAfterImport: Schema.Boolean,
          afterImports: LoadSnapshot,
          afterIdleRpcs: LoadSnapshot,
          afterHeldTick: LoadSnapshot,
          queued: Schema.Number,
        })
      );

      const out = Schema.decodeUnknownSync(ProbeOutput)(proc.stdout.toString().trim());

      expect(out.afterLockedOff).toEqual({
        state: "off",
        reason: "env-disabled",
        lockedOff: true,
        collector: false,
      });
      expect(out.collectorAfterImport).toBe(true);
      expect(out.afterImports).toEqual({ noble: 0, rollupAcc: false, delivery: false });
      expect(out.afterIdleRpcs).toEqual({ noble: 0, rollupAcc: false, delivery: false });
      expect(out.afterHeldTick).toEqual({ noble: 0, rollupAcc: false, delivery: true });
      expect(out.queued).toBe(1);
    }
  );
});

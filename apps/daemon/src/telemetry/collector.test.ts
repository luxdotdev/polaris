import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  CommandId,
  DomainEvent,
  ReplyStats,
  SessionId,
  TurnId,
  TurnItem,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { resolveConsent } from "@polaris/telemetry/consent";
import { Effect, Layer, Schema } from "effect";
import { tempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { daemonTelemetrySourceLayer } from "./collector.ts";
import { makeSession, makeTurn } from "./rollup/rollup.testing.ts";
import { DaemonTelemetrySource } from "./send/index.ts";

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

describe("live DaemonTelemetrySource collector", () => {
  test("does not subscribe when consent is off; unsubscribes and discards in-memory drafts on opt-out", async () => {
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

          expect(yield* store.subscriberCount).toBe(0);
          source.consentChanged?.(offConsent);
          expect(yield* store.subscriberCount).toBe(0);

          source.consentChanged?.(sendingConsent);
          expect(yield* store.subscriberCount).toBe(1);

          const sid = SessionId.make("s-opt-out");
          const tid = TurnId.make("t-opt-out");

          yield* commitEvents(store, "cmd-ws", [
            DomainEvent.cases.WorkspaceRegistered.make({
              workspace: makeWorkspace("2026-12-09T10:00:00.000Z"),
            }),
          ]);

          yield* commitEvents(store, "cmd-turn", [
            DomainEvent.cases.SessionCreated.make({ session: makeSession(sid) }),
            DomainEvent.cases.TurnStarted.make({
              turn: makeTurn(sid, tid, { startedAt: "2026-12-09T10:05:00.000Z" }),
            }),
            DomainEvent.cases.TurnItemCompleted.make({
              sessionId: sid,
              turnId: tid,
              subagentId: null,
              item: TurnItem.cases.AssistantMessage.make({
                id: "m-1",
                text: "done",
                stats: new ReplyStats({ outputTokens: 150, latencyMs: 250, durationMs: 1_000 }),
              }),
            }),
            DomainEvent.cases.TurnEnded.make({
              turn: makeTurn(sid, tid, {
                status: "completed",
                startedAt: "2026-12-09T10:05:00.000Z",
                endedAt: "2026-12-09T10:05:02.000Z",
              }),
            }),
          ]);

          // Withdraw consent mid-hour: must unsubscribe and drop accumulated in-memory drafts.
          source.consentChanged?.(offConsent);
          expect(yield* store.subscriberCount).toBe(0);

          source.consentChanged?.(sendingConsent);
          expect(yield* store.subscriberCount).toBe(1);

          const drafts = yield* source.collect(
            Date.parse("2026-12-09T11:05:00.000Z"),
            sendingConsent
          );

          expect(drafts).toEqual([]);
        }).pipe(Effect.provide(layer))
      )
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

  test("keeps @noble crypto and the rollup accumulator unloaded at startup, while idle, and during held queuing", () => {
    const dir = tempDir();

    const script = `
      const { Effect, Layer } = await import("effect");
      const { EventStore } = await import("./src/store/EventStore.ts");
      const { daemonTelemetrySourceLayer } = await import("./src/telemetry/collector.ts");
      const { DaemonTelemetry, daemonTelemetryLayer } = await import("./src/telemetry/send/index.ts");
      const { resolveConsent } = await import("@polaris/telemetry/consent");

      const loaded = () => {
        const keys = Object.keys(require.cache);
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

      console.log(JSON.stringify({ afterImports, afterIdleRpcs, afterHeldTick, queued: delivery.status().queuedReports }));
    `;

    const proc = Bun.spawnSync(["bun", "-e", script], {
      cwd: join(import.meta.dir, "../.."),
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
        afterImports: LoadSnapshot,
        afterIdleRpcs: LoadSnapshot,
        afterHeldTick: LoadSnapshot,
        queued: Schema.Number,
      })
    );

    const out = Schema.decodeUnknownSync(ProbeOutput)(proc.stdout.toString().trim());

    expect(out.afterImports).toEqual({ noble: 0, rollupAcc: false, delivery: false });
    expect(out.afterIdleRpcs).toEqual({ noble: 0, rollupAcc: false, delivery: false });
    expect(out.afterHeldTick).toEqual({ noble: 0, rollupAcc: false, delivery: true });
    expect(out.queued).toBe(1);
  });
});

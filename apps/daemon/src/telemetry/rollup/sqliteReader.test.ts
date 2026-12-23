import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AgentSession,
  Command,
  DomainEvent,
  ReplyStats,
  SessionId,
  SessionPlacement,
  TelemetryInstallationId,
  Turn,
  TurnId,
  TurnItem,
  WorkspaceId,
  type Workspace,
} from "@polaris/protocol";
import {
  checkPlausible,
  decodeTelemetryReport,
  HISTOGRAM_SPECS,
  bucketIndex,
} from "@polaris/telemetry";
import { Deferred, Effect, Fiber, Predicate, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Engine } from "../../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitForModel,
} from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { EventStore } from "../../store/EventStore.ts";
import { EventJson } from "../../store/eventJson.ts";
import { openUsageDb } from "../../usage/db.ts";
import {
  createRollupAccumulator,
  foldStateSqlite,
  isRollupLiveItem,
  iterateStateSqliteEvents,
  type ReportMetadata,
} from "./index.ts";

const INSTALL_ID = TelemetryInstallationId.make("b".repeat(32));

const META: ReportMetadata = {
  installationId: INSTALL_ID,
  channel: "stable",
  appVersion: "0.14.0",
  origin: "seed",
  environment: {
    os: "darwin",
    arch: "arm64",
    performanceClass: "high",
    harnesses: [{ harness: "claude", version: "2.1.283" }],
  },
};

describe("telemetry rollup live vs read-only state.sqlite parity", () => {
  test("live incremental fold over fake Harness events matches read-only historic state.sqlite replay", async () => {
    const dir = tempDir();
    const stateDbPath = join(dir, "state.sqlite");
    const usageDbPath = join(dir, "usage.sqlite");

    const driver = makeFakeDriver("claude", {
      onTurn: (input) => [
        // Emit visualize tool call, initial reply without stats, then re-completed reply with stats.
        HarnessEvent.ItemCompleted({
          turnId: input.turnId,
          item: TurnItem.cases.ToolCall.make({
            id: `viz-${input.turnId}`,
            name: "mcp__polaris__visualize",
            kind: "mcp",
            mcp: { server: "polaris", tool: "visualize" },
            input: { title: "Chart" },
            output: { ok: true },
            status: "completed",
          }),
        }),
        HarnessEvent.ItemCompleted({
          turnId: input.turnId,
          item: TurnItem.cases.AssistantMessage.make({
            id: `msg-${input.turnId}`,
            text: "Finished analysis",
            stats: null,
          }),
        }),
        HarnessEvent.ItemCompleted({
          turnId: input.turnId,
          item: TurnItem.cases.AssistantMessage.make({
            id: `msg-${input.turnId}`,
            text: "Finished analysis",
            stats: new ReplyStats({
              outputTokens: 320,
              latencyMs: 450,
              durationMs: 4_000,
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
    const layer = engineLayer({ filename: stateDbPath, fakes, drivers: [driver] });
    const hourMs = Date.parse("2026-12-09T10:00:00Z");

    const liveAcc = createRollupAccumulator({ fromBeginning: true });
    let capturedCursor: string | null = null;
    const sKnown = SessionId.make("s-known");
    const sCustom = SessionId.make("s-custom");

    await Effect.runPromise(
      Effect.andThen(
        TestClock.setTime(hourMs + 1_000),
        Effect.scoped(
          Effect.gen(function* () {
            const engine = yield* Engine;
            const store = yield* EventStore;
            const folded = yield* Deferred.make<void>();

            const stream = yield* store.subscribe({
              filter: isRollupLiveItem,
              includeConstellation: true,
            });

            const consumer = yield* Stream.runForEach(stream, (item) =>
              Effect.gen(function* () {
                if (!Predicate.isTagged(item, "Event")) return;
                liveAcc.step(item.envelope);
                const { event } = item.envelope;

                if (Predicate.isTagged(event, "TurnEnded") && event.turn.sessionId === sCustom) {
                  yield* Deferred.succeed(folded, undefined);
                }
              })
            ).pipe(Effect.forkScoped);

            const repo = fakeRepo();

            yield* engine.dispatch({
              commandId: cid(),
              command: Command.cases.RegisterWorkspace.make({ path: repo, name: "demo" }),
              deviceLabel: "MacStudio",
            });

            const model = yield* waitForModel((m) =>
              [...m.workspaces.values()].some((w) => w.path === repo)
            );

            const workspace: Workspace = [...model.workspaces.values()].find(
              (w) => w.path === repo
            )!;

            // Session 1: catalogue model (claude-opus-5-5).
            yield* engine.dispatch({
              commandId: cid(),
              command: Command.cases.StartSession.make({
                sessionId: sKnown,
                workspaceId: workspace.id,
                harness: "claude",
                placement: SessionPlacement.cases.InPlace.make({}),
                permissionMode: "supervised",
                model: "claude-opus-5-5",
                effort: null,
                prompt: "Build the rollup",
                attachments: [],
              }),
              deviceLabel: "MacStudio",
            });

            const known = yield* waitForModel(
              (m) => m.sessions.get(sKnown)?.session.state === "idle"
            );

            capturedCursor = known.sessions.get(sKnown)?.session.harnessCursor ?? null;

            // Session 2: non-catalogue custom model -> must fold to "custom".
            yield* engine.dispatch({
              commandId: cid(),
              command: Command.cases.StartSession.make({
                sessionId: sCustom,
                workspaceId: workspace.id,
                harness: "claude",
                placement: SessionPlacement.cases.InPlace.make({}),
                permissionMode: "supervised",
                model: "internal/private-model-v9",
                effort: null,
                prompt: "Run custom model",
                attachments: [],
              }),
              deviceLabel: "MacStudio",
            });

            yield* waitForModel((m) => m.sessions.get(sCustom)?.session.state === "idle");
            yield* Deferred.await(folded);

            // The open EventStore has both sidecars and pages written after the WAL header.
            expect(existsSync(`${stateDbPath}-shm`)).toBe(true);
            expect(statSync(`${stateDbPath}-wal`).size).toBeGreaterThan(32);
            const liveReports = liveAcc.buildReports(META);
            const historicReports = foldStateSqlite(stateDbPath, META, { batchSize: 2 });

            expect(historicReports).toEqual(liveReports);
            expect(historicReports).toHaveLength(1);

            const report = historicReports[0]!;
            const decoded = decodeTelemetryReport(report);

            expect(checkPlausible(decoded, { now: hourMs + 3_600_000 }).ok).toBe(true);
            expect(report.onboarding).toEqual([
              "first-workspace",
              "first-session",
              "first-turn-completed",
            ]);
            expect(report.features).toEqual([{ feature: "visualizations", count: 2 }]);

            const knownRow = report.usage.find((u) => u.model === "claude-opus-5-5");
            const customRow = report.usage.find((u) => u.model === "custom");

            expect(knownRow?.turns).toBe(1);
            expect(knownRow?.outputTokens).toBe(320);
            expect(knownRow?.generationMs).toBe(4_000);
            expect(knownRow?.ttftMs?.counts[bucketIndex(HISTOGRAM_SPECS.ttftMs.bounds, 450)!]).toBe(
              1
            );
            expect(
              knownRow?.tokensPerSec?.counts[bucketIndex(HISTOGRAM_SPECS.tokensPerSec.bounds, 80)!]
            ).toBe(1);
            expect(customRow?.turns).toBe(1);

            yield* Fiber.interrupt(consumer);
          })
        ).pipe(Effect.provide(layer))
      ).pipe(Effect.provide(TestClock.layer()))
    );

    // Seed a read-only usage.sqlite with one Agent Session row and one outside-Polaris row.
    const usageDb = openUsageDb(usageDbPath);

    try {
      const nativeId = capturedCursor ?? "native-1";

      usageDb.run("INSERT INTO session_map (harness, native, session_id) VALUES (?, ?, ?)", [
        "claude",
        nativeId,
        sKnown,
      ]);
      usageDb.run(
        `INSERT INTO usage (harness, native, ts, hour, model, input, cache_read, cache_write, output, reasoning)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          "claude",
          nativeId,
          hourMs + 1_000,
          hourMs,
          "claude-opus-5-5",
          12_000,
          80_000,
          5_000,
          350,
          0,
        ]
      );
      // Outside Polaris (no matching session_map entry) -> must be excluded.
      usageDb.run(
        `INSERT INTO usage (harness, native, ts, hour, model, input, cache_read, cache_write, output, reasoning)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ["claude", "outside-cli", hourMs + 2_000, hourMs, "claude-opus-5-5", 99_000, 0, 0, 9_999, 0]
      );
    } finally {
      usageDb.close();
    }

    // Mark both databases read-only on disk to prove the historic reader never writes.
    chmodSync(stateDbPath, 0o444);
    chmodSync(usageDbPath, 0o444);

    try {
      const withUsage = foldStateSqlite(stateDbPath, META, { usageDbPath });

      expect(withUsage).toHaveLength(1);
      const known = withUsage[0]!.usage.find((u) => u.model === "claude-opus-5-5");

      expect(known?.inputTokens).toBe(12_000);
      expect(known?.cacheReadTokens).toBe(80_000);
      expect(known?.cacheWriteTokens).toBe(5_000);
      // Takes authoritative 350 from usage.sqlite rather than double-counting 320 + 350 or adding outside 9,999.
      expect(known?.outputTokens).toBe(350);
    } finally {
      chmodSync(stateDbPath, 0o644);
      chmodSync(usageDbPath, 0o644);
    }
  });

  test("sinceHour replay preserves session metadata and reply timing from hours before a Turn completes in-window", () => {
    const dir = tempDir();
    const stateDbPath = join(dir, "historic-state.sqlite");
    const db = new Database(stateDbPath, { create: true });

    try {
      db.run(`
        CREATE TABLE events (
          sequence INTEGER PRIMARY KEY,
          stream_kind TEXT NOT NULL,
          session_id TEXT,
          event_type TEXT NOT NULL,
          command_id TEXT,
          occurred_at TEXT NOT NULL,
          payload TEXT NOT NULL
        )
      `);

      const insert = db.query(
        `INSERT INTO events (sequence, stream_kind, session_id, event_type, command_id, occurred_at, payload)
         VALUES (?, ?, ?, ?, NULL, ?, ?)`
      );

      const sid = SessionId.make("s-old");
      const ws = WorkspaceId.make("ws-old");

      const created = DomainEvent.cases.SessionCreated.make({
        session: new AgentSession({
          id: sid,
          workspaceId: ws,
          harness: "codex",
          title: "Old session",
          cwd: "/tmp/repo",
          worktreeId: null,
          state: "starting",
          permissionMode: "supervised",
          model: "gpt-6.2-sol",
          effort: null,
          parentSessionId: null,
          forkedFromTurnId: null,
          harnessCursor: null,
          turnCount: 0,
          contextUsage: null,
          lastError: null,
          origin: "reviewer",
          createdAt: "2026-12-01T08:00:00.000Z",
          updatedAt: "2026-12-01T08:00:00.000Z",
        }),
      });

      const oldTurn = DomainEvent.cases.TurnEnded.make({
        turn: new Turn({
          id: TurnId.make("t-old"),
          sessionId: sid,
          index: 0,
          prompt: "old",
          attachments: [],
          model: "gpt-6.2-sol",
          effort: null,
          status: "completed",
          checkpointBefore: null,
          checkpointAfter: null,
          startedAt: "2026-12-01T08:01:00.000Z",
          endedAt: "2026-12-01T08:01:20.000Z",
        }),
      });

      const newReply = DomainEvent.cases.TurnItemCompleted.make({
        sessionId: sid,
        turnId: TurnId.make("t-new"),
        subagentId: null,
        item: TurnItem.cases.AssistantMessage.make({
          id: "m-new",
          text: "review complete",
          stats: new ReplyStats({ outputTokens: 150, latencyMs: 300, durationMs: 1_500 }),
        }),
      });

      const newTurn = DomainEvent.cases.TurnEnded.make({
        turn: new Turn({
          id: TurnId.make("t-new"),
          sessionId: sid,
          index: 1,
          prompt: "new",
          attachments: [],
          model: "gpt-6.2-sol",
          effort: null,
          status: "completed",
          checkpointBefore: null,
          checkpointAfter: null,
          startedAt: "2026-12-07T20:00:00.000Z",
          endedAt: "2026-12-08T14:05:10.000Z",
        }),
      });

      insert.run(
        1,
        "session",
        sid,
        "SessionCreated",
        "2026-12-01T08:00:00.000Z",
        EventJson.encode(created)
      );
      insert.run(
        2,
        "session",
        sid,
        "TurnEnded",
        "2026-12-01T08:01:20.000Z",
        EventJson.encode(oldTurn)
      );
      insert.run(
        3,
        "session",
        sid,
        "TurnItemCompleted",
        "2026-12-07T20:00:10.000Z",
        EventJson.encode(newReply)
      );
      insert.run(
        4,
        "session",
        sid,
        "TurnEnded",
        "2026-12-08T14:05:10.000Z",
        EventJson.encode(newTurn)
      );
    } finally {
      db.close();
    }

    const reports = foldStateSqlite(stateDbPath, META, {
      sinceHour: "2026-12-08T00:00:00Z",
      untilHour: "2026-12-09T00:00:00Z",
    });

    const upToFirstReply = [
      ...iterateStateSqliteEvents(stateDbPath, { untilHour: "2026-12-01T08:00:00Z" }),
    ];

    // The bound is exclusive, and the session was created exactly on that hour.
    expect(upToFirstReply).toEqual([]);
    expect(reports).toHaveLength(1);
    expect(reports[0]!.hour).toBe("2026-12-08T14:00:00Z");
    expect(reports[0]!.onboarding).toEqual([]);
    expect(reports[0]!.usage).toHaveLength(1);
    expect(reports[0]!.usage[0]!.harness).toBe("codex");
    expect(reports[0]!.usage[0]!.model).toBe("gpt-6.2-sol");
    expect(reports[0]!.usage[0]!.sessionStart).toBe("reviewer");
    expect(reports[0]!.usage[0]!.turns).toBe(1);
    expect(reports[0]!.usage[0]!.outputTokens).toBe(150);
    expect(reports[0]!.usage[0]!.generationMs).toBe(1_500);
  });
});

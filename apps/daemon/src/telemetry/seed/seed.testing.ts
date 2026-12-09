/**
 * Shared fixture builders for `telemetry/seed` unit and slow tests (ENG-1393).
 */
import { Database } from "bun:sqlite";
import { join } from "node:path";
import {
  AgentSession,
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  DomainEvent,
  PRODUCT_TELEMETRY_SETTING_KEY,
  type ProductTelemetrySettings,
  ReplyStats,
  SessionId,
  Turn,
  TurnId,
  TurnItem,
  WorkspaceId,
} from "@polaris/protocol";
import { hostSettings } from "../../settings/index.ts";
import { EventJson } from "../../store/eventJson.ts";
import { openUsageDb } from "../../usage/db.ts";

export const persistSeedConsent = (
  home: string,
  overrides: Partial<ProductTelemetrySettings> = {}
) =>
  hostSettings(join(home, "host-settings.json")).set(PRODUCT_TELEMETRY_SETTING_KEY, {
    ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
    noticeDismissedAt: "2026-12-09T12:00:00.000Z",
    ...overrides,
  });

export const RELEASE_SEED_MAIN = "/$bunfs/root/polaris";

export interface SeedFixturePaths {
  readonly stateDbPath: string;
  readonly usageDbPath: string;
  readonly includeErrors?: boolean;
}

/**
 * Creates a small realistic `state.sqlite` + `usage.sqlite` spanning three hours:
 * - Pre-window session creation (2026-12-01T08:00Z) + pre-window Turn
 * - Hour 1 (2026-12-07T10:00Z): catalogue model `claude-opus-5-5` with usage.sqlite overlay + visualize feature
 * - Hour 2 (2026-12-08T14:00Z): `gpt-6.2-sol` (reviewer) + custom model folded to `custom`
 * - Current in-progress hour (2026-12-09T12:00Z): must be excluded when `now` is 2026-12-09T12:30Z
 */
export const createSeedFixture = (paths: SeedFixturePaths): void => {
  const db = new Database(paths.stateDbPath, { create: true });

  try {
    db.run("PRAGMA journal_mode = WAL");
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

    const ws = WorkspaceId.make("ws-seed");
    const sClaude = SessionId.make("s-claude");
    const sCodex = SessionId.make("s-codex");
    const sCustom = SessionId.make("s-custom");

    let seq = 0;

    const push = (sessionId: SessionId, occurredAt: string, event: DomainEvent): void => {
      seq += 1;
      insert.run(seq, "session", sessionId, event._tag, occurredAt, EventJson.encode(event));
    };

    const session = (
      id: SessionId,
      harness: string,
      model: string,
      origin: "reviewer" | null,
      createdAt: string
    ) =>
      new AgentSession({
        id,
        workspaceId: ws,
        harness,
        title: `Session ${id}`,
        cwd: "/tmp/repo",
        worktreeId: null,
        state: "starting",
        permissionMode: "supervised",
        model,
        effort: null,
        parentSessionId: null,
        forkedFromTurnId: null,
        harnessCursor: `native-${id}`,
        turnCount: 0,
        contextUsage: null,
        lastError: null,
        origin,
        createdAt,
        updatedAt: createdAt,
      });

    // Created before --since window to verify metadata resolution across window boundaries.
    push(
      sClaude,
      "2026-12-01T08:00:00.000Z",
      DomainEvent.cases.SessionCreated.make({
        session: session(sClaude, "claude", "claude-opus-5-5", null, "2026-12-01T08:00:00.000Z"),
      })
    );
    push(
      sClaude,
      "2026-12-01T08:02:00.000Z",
      DomainEvent.cases.TurnEnded.make({
        turn: new Turn({
          id: TurnId.make("t-early"),
          sessionId: sClaude,
          index: 0,
          prompt: "early turn",
          attachments: [],
          model: "claude-opus-5-5",
          effort: null,
          status: "completed",
          checkpointBefore: null,
          checkpointAfter: null,
          startedAt: "2026-12-01T08:01:00.000Z",
          endedAt: "2026-12-01T08:02:00.000Z",
        }),
      })
    );

    // Hour 1: 2026-12-07T10:00:00Z
    push(
      sClaude,
      "2026-12-07T10:05:00.000Z",
      DomainEvent.cases.TurnItemCompleted.make({
        sessionId: sClaude,
        turnId: TurnId.make("t-h1"),
        subagentId: null,
        item: TurnItem.cases.ToolCall.make({
          id: "viz-h1",
          name: "mcp__polaris__visualize",
          kind: "mcp",
          mcp: { server: "polaris", tool: "visualize" },
          input: {},
          output: {},
          status: "completed",
        }),
      })
    );
    push(
      sClaude,
      "2026-12-07T10:05:08.000Z",
      DomainEvent.cases.TurnItemCompleted.make({
        sessionId: sClaude,
        turnId: TurnId.make("t-h1"),
        subagentId: null,
        item: TurnItem.cases.AssistantMessage.make({
          id: "msg-h1",
          text: "Hour 1 reply",
          stats: new ReplyStats({ outputTokens: 300, latencyMs: 400, durationMs: 2_500 }),
        }),
      })
    );
    push(
      sClaude,
      "2026-12-07T10:05:10.000Z",
      DomainEvent.cases.TurnEnded.make({
        turn: new Turn({
          id: TurnId.make("t-h1"),
          sessionId: sClaude,
          index: 1,
          prompt: "hour 1",
          attachments: [],
          model: "claude-opus-5-5",
          effort: null,
          status: "completed",
          checkpointBefore: null,
          checkpointAfter: null,
          startedAt: "2026-12-07T10:05:00.000Z",
          endedAt: "2026-12-07T10:05:10.000Z",
        }),
      })
    );

    if (paths.includeErrors === true) {
      for (const occurredAt of ["2026-12-07T10:06:00.000Z", "2026-12-07T11:06:00.000Z"]) {
        push(
          sClaude,
          occurredAt,
          DomainEvent.cases.SessionStateChanged.make({
            sessionId: sClaude,
            state: "limited",
            reason: "Rate limit reached",
          })
        );
      }
    }

    // Hour 2: 2026-12-08T14:00:00Z (codex reviewer + custom model)
    push(
      sCodex,
      "2026-12-08T14:00:10.000Z",
      DomainEvent.cases.SessionCreated.make({
        session: session(sCodex, "codex", "gpt-6.2-sol", "reviewer", "2026-12-08T14:00:10.000Z"),
      })
    );
    push(
      sCodex,
      "2026-12-08T14:01:05.000Z",
      DomainEvent.cases.TurnItemCompleted.make({
        sessionId: sCodex,
        turnId: TurnId.make("t-h2-codex"),
        subagentId: null,
        item: TurnItem.cases.AssistantMessage.make({
          id: "msg-h2-codex",
          text: "Review ok",
          stats: new ReplyStats({ outputTokens: 200, latencyMs: 300, durationMs: 2_000 }),
        }),
      })
    );
    push(
      sCodex,
      "2026-12-08T14:01:10.000Z",
      DomainEvent.cases.TurnEnded.make({
        turn: new Turn({
          id: TurnId.make("t-h2-codex"),
          sessionId: sCodex,
          index: 0,
          prompt: "review",
          attachments: [],
          model: "gpt-6.2-sol",
          effort: null,
          status: "completed",
          checkpointBefore: null,
          checkpointAfter: null,
          startedAt: "2026-12-08T14:01:00.000Z",
          endedAt: "2026-12-08T14:01:10.000Z",
        }),
      })
    );

    push(
      sCustom,
      "2026-12-08T14:10:00.000Z",
      DomainEvent.cases.SessionCreated.make({
        session: session(
          sCustom,
          "claude",
          "private/custom-model",
          null,
          "2026-12-08T14:10:00.000Z"
        ),
      })
    );
    push(
      sCustom,
      "2026-12-08T14:10:20.000Z",
      DomainEvent.cases.TurnEnded.make({
        turn: new Turn({
          id: TurnId.make("t-h2-custom"),
          sessionId: sCustom,
          index: 0,
          prompt: "custom",
          attachments: [],
          model: "private/custom-model",
          effort: null,
          status: "completed",
          checkpointBefore: null,
          checkpointAfter: null,
          startedAt: "2026-12-08T14:10:05.000Z",
          endedAt: "2026-12-08T14:10:20.000Z",
        }),
      })
    );

    // Current in-progress hour (2026-12-09T12:00:00Z): must be excluded by default.
    push(
      sClaude,
      "2026-12-09T12:15:00.000Z",
      DomainEvent.cases.TurnEnded.make({
        turn: new Turn({
          id: TurnId.make("t-current"),
          sessionId: sClaude,
          index: 2,
          prompt: "in progress hour",
          attachments: [],
          model: "claude-opus-5-5",
          effort: null,
          status: "completed",
          checkpointBefore: null,
          checkpointAfter: null,
          startedAt: "2026-12-09T12:14:00.000Z",
          endedAt: "2026-12-09T12:15:00.000Z",
        }),
      })
    );
  } finally {
    db.close();
  }

  const usageDb = openUsageDb(paths.usageDbPath);

  try {
    const h1Ms = Date.parse("2026-12-07T10:00:00.000Z");

    usageDb.run("INSERT INTO session_map (harness, native, session_id) VALUES (?, ?, ?)", [
      "claude",
      "native-s-claude",
      "s-claude",
    ]);
    usageDb.run(
      `INSERT INTO usage (harness, native, ts, hour, model, input, cache_read, cache_write, output, reasoning)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "claude",
        "native-s-claude",
        h1Ms + 5_000,
        h1Ms,
        "claude-opus-5-5",
        10_000,
        40_000,
        2_500,
        350,
        0,
      ]
    );
    // Outside-Polaris Harness work (no session_map entry) must never enter seeded Reports.
    usageDb.run(
      `INSERT INTO usage (harness, native, ts, hour, model, input, cache_read, cache_write, output, reasoning)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["claude", "outside-cli", h1Ms + 6_000, h1Ms, "claude-opus-5-5", 99_000, 0, 0, 9_999, 0]
    );
  } finally {
    usageDb.close();
  }
};

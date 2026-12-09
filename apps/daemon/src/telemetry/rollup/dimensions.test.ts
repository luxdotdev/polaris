import { describe, expect, test } from "bun:test";
import {
  Actor,
  ApprovalRequest,
  Attempt,
  AttemptCause,
  AttemptId,
  Constellation,
  ConstellationSettings,
  DomainEvent,
  type EventEnvelope,
  PairingId,
  ReplyStats,
  RequestId,
  SessionId,
  Starter,
  Sweep,
  SweepId,
  SweepPairing,
  Task,
  TaskId,
  TaskSweep,
  TokenCounts,
  TurnId,
  TurnItem,
  UsageBucket,
  Workspace,
} from "@polaris/protocol";
import type { UtcHour } from "@polaris/telemetry";
import { classifyErrorTag, createRollupAccumulator, foldEvents } from "./index.ts";
import {
  assertSchemaAndPlausible,
  CID,
  HOST,
  makeEnvBuilder,
  makeSession,
  makeTurn,
  META,
  WS,
} from "./rollup.testing.ts";

describe("telemetry rollup dimensions, errors, and live draining", () => {
  test("classifies all six session-start dimensions from committed events", () => {
    const env = makeEnvBuilder();

    const makeConstellation = () =>
      new Constellation({
        id: CID,
        revision: 1,
        workspaceId: WS,
        hostId: HOST,
        leadSessionId: SessionId.make("s-interactive"),
        name: "Test",
        state: "running",
        tasks: [],
        attempts: [],
        pendingNotifications: [],
        settings: new ConstellationSettings({}),
        createdAt: "2026-12-09T10:00:00.000Z",
        updatedAt: "2026-12-09T10:00:00.000Z",
      });

    const events: Array<EventEnvelope> = [
      env(
        "2026-12-09T10:00:00.000Z",
        DomainEvent.cases.SessionCreated.make({ session: makeSession("s-interactive") })
      ),
      env(
        "2026-12-09T10:00:01.000Z",
        DomainEvent.cases.SessionCreated.make({
          session: makeSession("s-reviewer", { origin: "reviewer" }),
        })
      ),
      env(
        "2026-12-09T10:00:02.000Z",
        DomainEvent.cases.SessionCreated.make({
          session: makeSession("s-worker", { worker: { constellationId: CID } }),
        })
      ),
      env(
        "2026-12-09T10:00:03.000Z",
        DomainEvent.cases.ConstellationStarted.make({
          constellationId: CID,
          revision: 1,
          constellation: makeConstellation(),
        })
      ),
      env(
        "2026-12-09T10:00:04.000Z",
        DomainEvent.cases.TaskDeclared.make({
          constellationId: CID,
          revision: 2,
          task: new Task({
            id: TaskId.make("S1"),
            title: "Security sweep pair",
            kind: "task",
            brief: "sweep",
            revision: 1,
            canceled: false,
            sweep: TaskSweep.cases.Pair.make({
              of: TaskId.make("R1"),
              scope: "apps/daemon",
              harness: "claude",
              model: "claude-opus-5-5",
              effort: null,
            }),
          }),
        })
      ),
      env(
        "2026-12-09T10:00:05.000Z",
        DomainEvent.cases.SessionCreated.make({
          session: makeSession("s-sweep", { worker: { constellationId: CID } }),
        })
      ),
      env(
        "2026-12-09T10:00:06.000Z",
        DomainEvent.cases.AttemptStarted.make({
          constellationId: CID,
          revision: 3,
          attempt: new Attempt({
            id: AttemptId.make("att-1"),
            taskId: TaskId.make("S1"),
            revision: 1,
            cause: AttemptCause.cases.Initial.make({}),
            by: SessionId.make("s-interactive"),
            sessionId: SessionId.make("s-sweep"),
            hostId: HOST,
            worktree: "/tmp/wt",
            branch: "polaris/sweep",
            base: "deadbeef",
            state: "working",
            claimedAt: null,
            approvedByUserAt: null,
            handedUpAt: null,
            handedUpReason: null,
            nudgedAt: null,
            startedAt: "2026-12-09T10:00:06.000Z",
          }),
        })
      ),
      env(
        "2026-12-09T10:00:07.000Z",
        DomainEvent.cases.SessionCreated.make({
          session: makeSession("s-sweep-2", { worker: { constellationId: CID } }),
        })
      ),
      env(
        "2026-12-09T10:00:08.000Z",
        DomainEvent.cases.SweepStarted.make({
          sweep: new Sweep({
            id: SweepId.make("S-1"),
            workspaceId: WS,
            sessionId: SessionId.make("s-sweep-2"),
            harness: "claude",
            model: "claude-opus-5-5",
            source: null,
            scope: "apps/daemon",
            coverage: null,
            found: [],
            noLongerFound: [],
            fixed: [],
            startedAt: "2026-12-09T10:00:08.000Z",
            endedAt: null,
            pairing: new SweepPairing({
              constellationId: CID,
              taskId: TaskId.make("R1"),
              worker: TaskId.make("S1"),
              harness: "claude",
              model: "claude-opus-5-5",
              pairs: 2,
              partitioned: false,
            }),
          }),
        })
      ),
      env(
        "2026-12-09T10:00:09.000Z",
        DomainEvent.cases.SessionCreated.make({
          session: makeSession("s-remote", {
            starter: Starter.cases.RemoteAgent.make({ clientId: "cli-1", name: "Cloud Agent" }),
          }),
          starter: Starter.cases.RemoteAgent.make({ clientId: "cli-1", name: "Cloud Agent" }),
          actor: Actor.cases.RemoteAgent.make({ clientId: "cli-1", name: "Cloud Agent" }),
        })
      ),
      env(
        "2026-12-09T10:00:10.000Z",
        DomainEvent.cases.SessionCreated.make({
          session: makeSession("s-ext", {
            starter: Starter.cases.Extension.make({ pairingId: PairingId.make("pair-1") }),
          }),
          starter: Starter.cases.Extension.make({ pairingId: PairingId.make("pair-1") }),
          actor: Actor.cases.Extension.make({
            pairingId: PairingId.make("pair-1"),
            name: "Raycast",
          }),
        })
      ),
      ...[
        "s-interactive",
        "s-reviewer",
        "s-worker",
        "s-sweep",
        "s-sweep-2",
        "s-remote",
        "s-ext",
      ].map((sid, idx) =>
        env(
          `2026-12-09T10:05:0${idx}.000Z`,
          DomainEvent.cases.TurnEnded.make({
            turn: makeTurn(sid, `t-${idx}`, {
              startedAt: `2026-12-09T10:04:0${idx}.000Z`,
              endedAt: `2026-12-09T10:05:0${idx}.000Z`,
              status: "completed",
            }),
          })
        )
      ),
    ];

    const reports = foldEvents(events, META);

    assertSchemaAndPlausible(reports);
    expect(reports).toHaveLength(1);

    const byStart = new Map(reports[0]!.usage.map((u) => [u.sessionStart, u.turns]));

    expect(byStart.get("interactive")).toBe(1);
    expect(byStart.get("reviewer")).toBe(1);
    expect(byStart.get("constellation-worker")).toBe(1);
    expect(byStart.get("loop-sweep")).toBe(2);
    expect(byStart.get("remote-agent")).toBe(1);
    expect(byStart.get("extension")).toBe(1);
  });

  test("maps failures and rate limits to closed error tags without leaking free text or double-counting", () => {
    expect(classifyErrorTag("HTTP 429 rate limit reached", "failed")).toBe("harness-rate-limited");
    expect(classifyErrorTag("Request timed out after 90s", "failed")).toBe("harness-timeout");
    expect(classifyErrorTag("Sign in required (401)", "failed")).toBe("harness-auth-required");
    expect(classifyErrorTag("spawn claude ENOENT", "failed")).toBe("harness-spawn-failed");
    expect(classifyErrorTag("Harness process exited unexpectedly", "failed")).toBe(
      "harness-exited"
    );
    expect(classifyErrorTag("Worktree setup failed: git checkout", "failed")).toBe("git-error");
    expect(classifyErrorTag("anything else containing /Users/alice/secret", "failed")).toBe(
      "unknown"
    );
    expect(classifyErrorTag("custom quota message", "limited")).toBe("harness-rate-limited");

    const env = makeEnvBuilder();
    const sid = "s-err";

    const reports = foldEvents(
      [
        env(
          "2026-12-09T10:00:00.000Z",
          DomainEvent.cases.SessionCreated.make({ session: makeSession(sid) })
        ),
        env(
          "2026-12-09T10:01:00.000Z",
          DomainEvent.cases.TurnItemCompleted.make({
            sessionId: SessionId.make(sid),
            turnId: TurnId.make("t-1"),
            subagentId: null,
            item: TurnItem.cases.Error.make({
              id: "failure:t-1",
              message: "spawn claude ENOENT in /Users/secret/path",
            }),
          })
        ),
        env(
          "2026-12-09T10:01:00.000Z",
          DomainEvent.cases.TurnEnded.make({
            turn: makeTurn(sid, "t-1", { status: "failed", endedAt: "2026-12-09T10:01:00.000Z" }),
          })
        ),
        env(
          "2026-12-09T10:01:00.000Z",
          DomainEvent.cases.SessionStateChanged.make({
            sessionId: SessionId.make(sid),
            state: "failed",
            reason: "spawn claude ENOENT in /Users/secret/path",
          })
        ),
        env(
          "2026-12-09T10:02:00.000Z",
          DomainEvent.cases.SessionStateChanged.make({
            sessionId: SessionId.make(sid),
            state: "limited",
            reason: "Five hour window reached",
          })
        ),
      ],
      META,
      { fromBeginning: false }
    );

    assertSchemaAndPlausible(reports);
    expect(reports).toHaveLength(1);
    expect(reports[0]!.errors).toEqual([
      { tag: "harness-rate-limited", count: 1 },
      { tag: "harness-spawn-failed", count: 1 },
    ]);
    expect(JSON.stringify(reports[0])).not.toContain("/Users/secret/path");
  });

  test("supports incremental live draining, sequence deduplication, onboarding milestones, features, and UsageBucket token overlays", () => {
    const acc = createRollupAccumulator({ fromBeginning: true });
    const env = makeEnvBuilder();
    const sid = "s-live";

    const wsEvent = env(
      "2026-12-08T09:00:00.000Z",
      DomainEvent.cases.WorkspaceRegistered.make({
        workspace: new Workspace({
          id: WS,
          path: "/tmp/repo",
          name: "repo",
          isGitRepo: true,
          worktreeRoot: "/tmp/repo.worktrees",
          hidden: false,
          registeredAt: "2026-12-08T09:00:00.000Z",
        }),
      })
    );

    const sessionEvent = env(
      "2026-12-08T09:05:00.000Z",
      DomainEvent.cases.SessionCreated.make({ session: makeSession(sid) })
    );

    const visualizeItem = env(
      "2026-12-08T09:06:00.000Z",
      DomainEvent.cases.TurnItemCompleted.make({
        sessionId: SessionId.make(sid),
        turnId: TurnId.make("t-day1"),
        subagentId: null,
        item: TurnItem.cases.ToolCall.make({
          id: "viz-1",
          name: "mcp__polaris__visualize",
          kind: "mcp",
          mcp: { server: "polaris", tool: "visualize" },
          input: {},
          output: "ok",
          status: "completed",
        }),
      })
    );

    const approvalData = env(
      "2026-12-08T09:06:30.000Z",
      DomainEvent.cases.ApprovalRequested.make({
        request: new ApprovalRequest({
          id: RequestId.make("req-1"),
          sessionId: SessionId.make(sid),
          turnId: TurnId.make("t-day1"),
          kind: "tool",
          dataSource: {
            sourceId: "ds-1",
            sourceName: "prod",
            engine: "postgres",
            host: "db.local",
            port: 5432,
            database: "app",
            user: "readonly",
          },
          title: "Read DB",
          detail: null,
          options: [],
          openedAt: "2026-12-08T09:06:30.000Z",
        }),
      })
    );

    const replyItem = env(
      "2026-12-08T09:07:00.000Z",
      DomainEvent.cases.TurnItemCompleted.make({
        sessionId: SessionId.make(sid),
        turnId: TurnId.make("t-day1"),
        subagentId: null,
        item: TurnItem.cases.AssistantMessage.make({
          id: "reply-1",
          text: "Here you go",
          stats: new ReplyStats({ outputTokens: 500, latencyMs: 600, durationMs: 5_000 }),
        }),
      })
    );

    const turnDay1 = env(
      "2026-12-08T09:07:10.000Z",
      DomainEvent.cases.TurnEnded.make({
        turn: makeTurn(sid, "t-day1", {
          startedAt: "2026-12-08T09:05:30.000Z",
          endedAt: "2026-12-08T09:07:10.000Z",
          status: "completed",
        }),
      })
    );

    const turnDay2 = env(
      "2026-12-09T11:15:00.000Z",
      DomainEvent.cases.TurnEnded.make({
        turn: makeTurn(sid, "t-day2", {
          startedAt: "2026-12-09T11:14:00.000Z",
          endedAt: "2026-12-09T11:15:00.000Z",
          status: "completed",
        }),
      })
    );

    for (const item of [wsEvent, sessionEvent, visualizeItem, approvalData, replyItem, turnDay1]) {
      acc.step(item);
    }

    acc.step(turnDay1);

    acc.applyUsageBucket(
      new UsageBucket({
        hour: "2026-12-08T09:00:00.000Z",
        harness: "claude",
        model: "claude-opus-5-5",
        sessionId: SessionId.make(sid),
        tokens: new TokenCounts({
          input: 4_000,
          cacheRead: 32_000,
          cacheWrite: 2_500,
          output: 540,
          reasoning: 120,
          cacheWrite1h: 0,
        }),
        reportedCost: null,
        longContext: [],
      })
    );

    acc.step(turnDay2);

    const currentHour: UtcHour = "2026-12-09T11:00:00Z";
    const drained = acc.drainCompletedHours(currentHour, META);

    assertSchemaAndPlausible(drained);
    expect(drained).toHaveLength(1);
    expect(drained[0]!.hour).toBe("2026-12-08T09:00:00Z");
    expect(drained[0]!.onboarding).toEqual([
      "first-workspace",
      "first-session",
      "first-turn-completed",
    ]);
    expect(drained[0]!.features).toEqual([
      { feature: "data", count: 1 },
      { feature: "visualizations", count: 1 },
    ]);
    expect(drained[0]!.usage[0]!.turns).toBe(1);
    expect(drained[0]!.usage[0]!.inputTokens).toBe(4_000);
    expect(drained[0]!.usage[0]!.cacheReadTokens).toBe(32_000);
    expect(drained[0]!.usage[0]!.cacheWriteTokens).toBe(2_500);
    expect(drained[0]!.usage[0]!.outputTokens).toBe(540);
    expect(drained[0]!.usage[0]!.generationMs).toBe(5_000);

    expect(acc.hours()).toEqual([currentHour]);
    const day2Snapshot = acc.snapshotHour(currentHour, META);

    expect(day2Snapshot).not.toBeNull();
    assertSchemaAndPlausible([day2Snapshot!]);
    expect(day2Snapshot!.onboarding).toEqual(["returned-second-day"]);
    expect(day2Snapshot!.usage[0]!.turns).toBe(1);
  });
});

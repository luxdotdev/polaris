import { describe, expect, test } from "bun:test";
import {
  AsideAnswerer,
  AsideEntryId,
  AsideId,
  DomainEvent,
  type EventEnvelope,
  ReplyStats,
  SessionId,
  Subagent,
  SubagentId,
  TokenCounts,
  TurnId,
  TurnItem,
  UsageBucket,
  Worktree,
  WorktreeId,
} from "@polaris/protocol";
import {
  bucketIndex,
  decodeTelemetryReport,
  HISTOGRAM_SPECS,
  histogramSampleCount,
  TELEMETRY_MODEL_CATALOGUE,
} from "@polaris/telemetry";
import { foldEvents, replyStatsFromTimings } from "./index.ts";
import {
  assertSchemaAndPlausible,
  makeEnvBuilder,
  makeSession,
  makeTurn,
  META,
  WS,
} from "./rollup.testing.ts";

describe("telemetry rollup fold", () => {
  test("keeps the most-used dimensions when an hour would exceed the Report limit", () => {
    const env = makeEnvBuilder();
    const popular = "claude-opus-5-5";
    const others = TELEMETRY_MODEL_CATALOGUE.filter((model) => model !== popular).slice(0, 56);

    const events = [...others, popular, popular].flatMap((model, index) => {
      const sessionId = `s-${index}`;
      const endedAt = "2026-12-09T10:06:00.000Z";

      return [
        env(
          "2026-12-09T10:05:00.000Z",
          DomainEvent.cases.SessionCreated.make({ session: makeSession(sessionId, { model }) })
        ),
        env(
          endedAt,
          DomainEvent.cases.TurnEnded.make({
            turn: makeTurn(sessionId, `t-${index}`, { model, endedAt, status: "completed" }),
          })
        ),
      ];
    });

    const [report] = foldEvents(events, META);

    if (report?.histograms.turnDurationMs === undefined) throw new Error("Missing Turn durations");

    expect(report.usage).toHaveLength(56);
    expect(report.usage.find((entry) => entry.model === popular)?.turns).toBe(2);
    expect(histogramSampleCount(report.histograms.turnDurationMs)).toBe(58);
    expect(report).toMatchObject(decodeTelemetryReport(report));
  });

  test("computes TTFT from ReplyStats and tokens/sec over active generation time only", () => {
    const env = makeEnvBuilder();
    const sid = "s-gen-time";
    const tid = "t-gen-time";
    const startedAt = "2026-12-09T10:05:00.000Z";
    const endedAt = "2026-12-09T10:05:24.700Z";

    const events: Array<EventEnvelope> = [
      env(
        "2026-12-09T10:00:00.000Z",
        DomainEvent.cases.SessionCreated.make({ session: makeSession(sid) })
      ),
      env(
        startedAt,
        DomainEvent.cases.TurnStarted.make({ turn: makeTurn(sid, tid, { startedAt }) })
      ),
      // First completion of m1 has stats: null; second completion supersedes it with ReplyStats.
      env(
        "2026-12-09T10:05:01.400Z",
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: SessionId.make(sid),
          turnId: TurnId.make(tid),
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({
            id: "m1",
            text: "Checking the file",
            stats: null,
          }),
        })
      ),
      env(
        "2026-12-09T10:05:01.450Z",
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: SessionId.make(sid),
          turnId: TurnId.make(tid),
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({
            id: "m1",
            text: "Checking the file",
            stats: new ReplyStats({ outputTokens: 100, latencyMs: 400, durationMs: 1_000 }),
          }),
        })
      ),
      // 20 s tool execution wait does not count as generation time.
      env(
        "2026-12-09T10:05:21.450Z",
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: SessionId.make(sid),
          turnId: TurnId.make(tid),
          subagentId: null,
          item: TurnItem.cases.ToolCall.make({
            id: "tool-1",
            name: "read",
            kind: "read",
            input: {},
            output: "ok",
            status: "completed",
          }),
        })
      ),
      // Second model call in the same Turn: 300 output tokens in 3,000 ms (100 tok/s).
      env(
        "2026-12-09T10:05:24.650Z",
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: SessionId.make(sid),
          turnId: TurnId.make(tid),
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({
            id: "m2",
            text: "Done",
            stats: new ReplyStats({ outputTokens: 300, latencyMs: 300, durationMs: 3_000 }),
          }),
        })
      ),
      env(
        endedAt,
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn(sid, tid, { startedAt, endedAt, status: "completed" }),
        })
      ),
    ];

    const reports = foldEvents(events, META);

    assertSchemaAndPlausible(reports);
    expect(reports).toHaveLength(1);

    const report = reports[0]!;

    expect(report.hour).toBe("2026-12-09T10:00:00Z");
    expect(report.usage).toHaveLength(1);

    const usage = report.usage[0]!;

    expect(usage.harness).toBe("claude");
    expect(usage.model).toBe("claude-opus-5-5");
    expect(usage.sessionStart).toBe("interactive");
    expect(usage.turns).toBe(1);
    expect(usage.outputTokens).toBe(400);
    expect(usage.generationMs).toBe(4_000);

    const expectedTtftIdx = bucketIndex(HISTOGRAM_SPECS.ttftMs.bounds, 400)!;

    expect(usage.ttftMs?.counts[expectedTtftIdx]).toBe(1);
    expect(report.histograms.ttftMs?.counts[expectedTtftIdx]).toBe(1);

    // tokens/sec = 400 / 4.0s = 100 tok/s (generation time only, not 400 / 24.7s = 16.2).
    const expectedTpsIdx = bucketIndex(HISTOGRAM_SPECS.tokensPerSec.bounds, 100)!;

    expect(usage.tokensPerSec?.counts[expectedTpsIdx]).toBe(1);
    expect(report.histograms.tokensPerSec?.counts[expectedTpsIdx]).toBe(1);

    const expectedDurIdx = bucketIndex(HISTOGRAM_SPECS.turnDurationMs.bounds, 24_700)!;

    expect(usage.turnDurationMs?.counts[expectedDurIdx]).toBe(1);
    expect(report.histograms.turnDurationMs?.counts[expectedDurIdx]).toBe(1);
  });

  test("computes TTFT and tokens/sec from raw requestedAt/startedAt/endedAt reply timings", () => {
    const stats = replyStatsFromTimings({
      requestedAt: 1_000,
      startedAt: 1_750,
      endedAt: 4_250,
      outputTokens: 200,
    });

    expect(stats.latencyMs).toBe(750);
    expect(stats.durationMs).toBe(2_500);
    expect(stats.outputTokens).toBe(200);

    const env = makeEnvBuilder();
    const sid = "s-raw-timing";
    const tid = "t-raw-timing";

    const reports = foldEvents(
      [
        env(
          "2026-12-09T10:00:00.000Z",
          DomainEvent.cases.SessionCreated.make({
            session: makeSession(sid, { harness: "codex", model: "gpt-6.2-sol" }),
          })
        ),
        env(
          "2026-12-09T10:10:00.000Z",
          DomainEvent.cases.TurnStarted.make({
            turn: makeTurn(sid, tid, {
              model: "gpt-6.2-sol",
              startedAt: "2026-12-09T10:10:00.000Z",
            }),
          })
        ),
        env(
          "2026-12-09T10:10:05.000Z",
          DomainEvent.cases.TurnEnded.make({
            turn: makeTurn(sid, tid, {
              model: "gpt-6.2-sol",
              startedAt: "2026-12-09T10:10:00.000Z",
              endedAt: "2026-12-09T10:10:05.000Z",
              status: "completed",
            }),
          })
        ),
      ],
      META,
      {
        replyTimings: [
          {
            sessionId: SessionId.make(sid),
            turnId: TurnId.make(tid),
            itemId: "call-1",
            requestedAt: 1_000,
            startedAt: 1_750,
            endedAt: 4_250,
            outputTokens: 200,
          },
        ],
      }
    );

    assertSchemaAndPlausible(reports);
    const usage = reports[0]!.usage[0]!;

    expect(usage.outputTokens).toBe(200);
    expect(usage.generationMs).toBe(2_500);
    expect(usage.ttftMs?.counts[bucketIndex(HISTOGRAM_SPECS.ttftMs.bounds, 750)!]).toBe(1);
    expect(usage.tokensPerSec?.counts[bucketIndex(HISTOGRAM_SPECS.tokensPerSec.bounds, 80)!]).toBe(
      1
    );
  });

  test("folds unknown Models and Harnesses to custom and keeps priority Turns under their catalogue Models", () => {
    const env = makeEnvBuilder();

    const events: Array<EventEnvelope> = [
      env(
        "2026-12-09T10:00:00.000Z",
        DomainEvent.cases.SessionCreated.make({
          session: makeSession("s-custom", {
            harness: "opencode",
            model: "local-corp/private-llama-70b",
          }),
        })
      ),
      env(
        "2026-12-09T10:01:00.000Z",
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn("s-custom", "t-1", {
            model: "local-corp/private-llama-70b",
            startedAt: "2026-12-09T10:00:10.000Z",
            endedAt: "2026-12-09T10:01:00.000Z",
            status: "completed",
          }),
        })
      ),
      env(
        "2026-12-09T10:02:00.000Z",
        DomainEvent.cases.SessionModelChanged.make({
          sessionId: SessionId.make("s-custom"),
          model: null,
          effort: null,
        })
      ),
      env(
        "2026-12-09T10:03:00.000Z",
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn("s-custom", "t-2", {
            model: null,
            startedAt: "2026-12-09T10:02:10.000Z",
            endedAt: "2026-12-09T10:03:00.000Z",
            status: "completed",
          }),
        })
      ),
      env(
        "2026-12-09T10:04:00.000Z",
        DomainEvent.cases.SessionCreated.make({
          session: makeSession("s-claude", {
            harness: "claude",
            model: "anthropic/claude-opus-4-6-20260501[1m]",
          }),
        })
      ),
      env(
        "2026-12-09T10:05:00.000Z",
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn("s-claude", "t-3", {
            model: "anthropic/claude-opus-4-6-20260501[1m]",
            startedAt: "2026-12-09T10:04:10.000Z",
            endedAt: "2026-12-09T10:05:00.000Z",
            status: "completed",
          }),
        })
      ),
      env(
        "2026-12-09T10:06:00.000Z",
        DomainEvent.cases.SessionCreated.make({
          session: makeSession("s-codex", {
            harness: "codex",
            model: "gpt-6.2-sol",
            serviceTier: "priority",
          }),
        })
      ),
      env(
        "2026-12-09T10:07:00.000Z",
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn("s-codex", "t-4", {
            model: "gpt-6.2-sol",
            serviceTier: "priority",
            startedAt: "2026-12-09T10:06:10.000Z",
            endedAt: "2026-12-09T10:07:00.000Z",
            status: "completed",
          }),
        })
      ),
      env(
        "2026-12-09T10:08:00.000Z",
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn("s-codex", "t-5", {
            model: "gpt-5.4",
            serviceTier: "priority",
            startedAt: "2026-12-09T10:07:10.000Z",
            endedAt: "2026-12-09T10:08:00.000Z",
            status: "completed",
          }),
        })
      ),
      env(
        "2026-12-09T10:09:00.000Z",
        DomainEvent.cases.SessionCreated.make({
          session: makeSession("s-unknown-harness", {
            harness: "private-internal-harness",
            model: "private-model",
          }),
        })
      ),
      env(
        "2026-12-09T10:10:00.000Z",
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn("s-unknown-harness", "t-6", {
            model: "private-model",
            startedAt: "2026-12-09T10:09:10.000Z",
            endedAt: "2026-12-09T10:10:00.000Z",
            status: "completed",
          }),
        })
      ),
    ];

    const reports = foldEvents(events, META);

    assertSchemaAndPlausible(reports);
    expect(reports).toHaveLength(1);

    const byKey = new Map(reports[0]!.usage.map((u) => [`${u.harness}|${u.model}`, u.turns]));

    expect(byKey.get("opencode|custom")).toBe(2);
    expect(byKey.get("claude|claude-opus-4-6")).toBe(1);
    expect(byKey.get("codex|gpt-6.2-sol")).toBe(1);
    expect(byKey.get("codex|gpt-5.4")).toBe(1);
    expect(byKey.get("custom|custom")).toBe(1);
  });

  test("ignores non-Turn events, incomplete/failed/interrupted/idleCompaction Turns, Subagent stats, and outside-Polaris usage", () => {
    const env = makeEnvBuilder();
    const sid = "s-ignore";

    const housekeepingEvents = [
      env(
        "2026-12-09T10:00:00.000Z",
        DomainEvent.cases.WorktreeDetected.make({
          worktree: new Worktree({
            id: WorktreeId.make("wt-1"),
            workspaceId: WS,
            path: "/tmp/repo",
            branch: "main",
            head: "abc1234",
            createdBySessionId: null,
            isMain: true,
          }),
        })
      ),
      env(
        "2026-12-09T10:01:00.000Z",
        DomainEvent.cases.SessionCreated.make({ session: makeSession(sid) })
      ),
      env(
        "2026-12-09T10:02:00.000Z",
        DomainEvent.cases.SessionRenamed.make({ sessionId: SessionId.make(sid), title: "New" })
      ),
      env(
        "2026-12-09T10:03:00.000Z",
        DomainEvent.cases.CheckpointRecorded.make({
          sessionId: SessionId.make(sid),
          turnId: TurnId.make("t-open"),
          ref: "refs/polaris/checkpoints/s/t",
          commit: "deadbeef",
        })
      ),
      env(
        "2026-12-09T10:04:00.000Z",
        DomainEvent.cases.TurnStarted.make({ turn: makeTurn(sid, "t-open") })
      ),
      env(
        "2026-12-09T10:05:00.000Z",
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn(sid, "t-interrupted", {
            status: "interrupted",
            endedAt: "2026-12-09T10:05:00.000Z",
          }),
        })
      ),
      env(
        "2026-12-09T10:06:00.000Z",
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn(sid, "t-failed", {
            status: "failed",
            endedAt: "2026-12-09T10:06:00.000Z",
          }),
        })
      ),
      env(
        "2026-12-09T10:07:00.000Z",
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn(sid, "t-compact", {
            status: "completed",
            idleCompaction: true,
            endedAt: "2026-12-09T10:07:00.000Z",
          }),
        })
      ),
      env(
        "2026-12-09T10:08:00.000Z",
        DomainEvent.cases.SubagentStarted.make({
          subagent: new Subagent({
            id: SubagentId.make("sub-1"),
            sessionId: SessionId.make(sid),
            turnId: TurnId.make("t-open"),
            parentItemId: null,
            title: "helper",
            agent: "Explore",
            model: "claude-haiku-4-5",
            status: "working",
            startedAt: "2026-12-09T10:08:00.000Z",
            endedAt: null,
          }),
        })
      ),
      env(
        "2026-12-09T10:09:00.000Z",
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: SessionId.make(sid),
          turnId: TurnId.make("t-open"),
          subagentId: SubagentId.make("sub-1"),
          item: TurnItem.cases.AssistantMessage.make({
            id: "sub-msg-1",
            text: "subagent output",
            stats: new ReplyStats({ outputTokens: 999, latencyMs: 50, durationMs: 500 }),
          }),
        })
      ),
    ];

    const housekeepingReports = foldEvents(housekeepingEvents, META, {
      fromBeginning: false,
      usageBuckets: [
        new UsageBucket({
          hour: "2026-12-09T10:00:00.000Z",
          harness: "claude",
          model: "claude-opus-5-5",
          sessionId: null,
          tokens: new TokenCounts({
            input: 50_000,
            cacheRead: 100_000,
            cacheWrite: 10_000,
            output: 8_000,
            reasoning: 0,
            cacheWrite1h: 0,
          }),
          reportedCost: null,
          longContext: [],
        }),
        new UsageBucket({
          hour: "2026-12-09T10:00:00.000Z",
          harness: "claude",
          model: "claude-opus-5-5",
          sessionId: SessionId.make(sid),
          tokens: new TokenCounts({
            input: 1_000,
            cacheRead: 0,
            cacheWrite: 0,
            output: 500,
            reasoning: 0,
            cacheWrite1h: 0,
          }),
          reportedCost: null,
          longContext: [],
        }),
      ],
    });

    expect(housekeepingReports).toEqual([]);

    const withCompletedTurn = foldEvents(
      [
        ...housekeepingEvents,
        env(
          "2026-12-09T10:10:00.000Z",
          DomainEvent.cases.TurnEnded.make({
            turn: makeTurn(sid, "t-open", {
              status: "completed",
              startedAt: "2026-12-09T10:04:00.000Z",
              endedAt: "2026-12-09T10:10:00.000Z",
            }),
          })
        ),
      ],
      META,
      { fromBeginning: false }
    );

    expect(withCompletedTurn.map((report) => report.usage)).toMatchObject([
      [{ turns: 1, outputTokens: 0 }],
    ]);
    expect(withCompletedTurn[0]?.histograms.ttftMs).toBeUndefined();

    const asideReports = foldEvents(
      [
        env(
          "2026-12-09T10:00:00.000Z",
          DomainEvent.cases.SessionCreated.make({ session: makeSession(sid) })
        ),
        env(
          "2026-12-09T10:15:00.000Z",
          DomainEvent.cases.AsideAsked.make({
            sessionId: SessionId.make(sid),
            asideId: AsideId.make("a-1"),
            entryId: AsideEntryId.make("ae-1"),
            question: "quick question",
            answeredBy: new AsideAnswerer({ harness: "claude", model: "claude-haiku-4-5" }),
            askedAt: "2026-12-09T10:15:00.000Z",
          })
        ),
        env(
          "2026-12-09T10:15:05.000Z",
          DomainEvent.cases.AsideAnswered.make({
            sessionId: SessionId.make(sid),
            asideId: AsideId.make("a-1"),
            entryId: AsideEntryId.make("ae-1"),
            answer: "quick answer",
            endedAt: "2026-12-09T10:15:05.000Z",
          })
        ),
      ],
      META,
      { fromBeginning: false }
    );

    assertSchemaAndPlausible(asideReports);
    expect(asideReports).toHaveLength(1);
    expect(asideReports[0]!.usage).toEqual([]);
    expect(asideReports[0]!.histograms).toEqual({});
    expect(asideReports[0]!.features).toEqual([{ feature: "asides", count: 1 }]);
  });
});

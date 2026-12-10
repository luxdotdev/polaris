import { expect, test } from "bun:test";
import { DomainEvent, SessionId, TokenCounts, UsageBucket } from "@polaris/protocol";
import { histogramSampleCount, type UtcHour } from "@polaris/telemetry/report";
import { createRollupAccumulator } from "./accumulator.ts";
import { makeEnvBuilder, makeSession, makeTurn, META } from "./rollup.testing.ts";

const hour: UtcHour = "2026-12-09T10:00:00Z";

const priorHour: UtcHour = "2026-12-09T09:00:00Z";

const endedAt = "2026-12-09T10:06:00.000Z";

const recordTurns = () => {
  const acc = createRollupAccumulator();
  const env = makeEnvBuilder();
  acc.seedSession(makeSession("alias", { model: "opus" }));
  acc.seedSession(makeSession("other", { model: "opus" }));

  for (const [sessionId, turnId, model] of [
    ["alias", "aliased", null],
    ["alias", "explicit", "claude-opus-4-6"],
    ["other", "no-usage", null],
  ] as const) {
    acc.step(
      env(
        endedAt,
        DomainEvent.cases.TurnEnded.make({
          turn: makeTurn(sessionId, turnId, { endedAt, model, status: "completed" }),
        })
      )
    );
  }

  return acc;
};

const usage = (sessionId: string, hour: UtcHour, model: string, output: number) =>
  new UsageBucket({
    hour,
    harness: "claude",
    model,
    sessionId: SessionId.make(sessionId),
    tokens: new TokenCounts({
      input: 900,
      output,
      cacheRead: 0,
      cacheWrite: 0,
      cacheWrite1h: 0,
      reasoning: 0,
    }),
    reportedCost: null,
    longContext: [],
  });

test("attributes an alias to the highest-output Model for that Agent Session and hour", () => {
  const acc = recordTurns();
  acc.applyUsageBucket(usage("alias", hour, "claude-opus-4-6-20260101", 125));
  acc.applyUsageBucket(usage("alias", hour, "claude-opus-5-5", 200));
  acc.applyUsageBucket(usage("alias", hour, "claude-opus-4-6", 100));

  const snapshot = acc.snapshotHour(hour, META);

  if (snapshot === null) throw new Error("expected an hourly Report");
  expect(snapshot.usage.map((entry) => [entry.model, entry.turns, entry.outputTokens])).toEqual([
    ["claude-opus-4-6", 2, 225],
    ["custom", 1, 0],
  ]);
  expect(
    snapshot.usage.map(
      (entry) => entry.turnDurationMs && histogramSampleCount(entry.turnDurationMs)
    )
  ).toEqual([2, 1]);
  expect(acc.drainCompletedHours("2026-12-09T11:00:00Z", META)).toEqual([snapshot]);
});

test("keeps the Model custom when the highest-output usage Model is not in the catalogue", () => {
  const acc = recordTurns();
  acc.applyUsageBucket(usage("alias", hour, "claude-opus-5-5", 100));
  acc.applyUsageBucket(usage("alias", hour, "private/custom-model", 200));
  expect(acc.snapshotHour(hour, META)?.usage.map((entry) => [entry.model, entry.turns])).toEqual([
    ["claude-opus-4-6", 1],
    ["custom", 2],
  ]);
});

test("keeps aliases custom without same-hour usage for their Agent Session", () => {
  const acc = recordTurns();
  acc.applyUsageBucket(usage("alias", priorHour, "claude-opus-5-5", 900));
  expect(acc.snapshotHour(hour, META)?.usage.map((entry) => [entry.model, entry.turns])).toEqual([
    ["claude-opus-4-6", 1],
    ["custom", 2],
  ]);
});

import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  CommandId,
  DomainEvent,
  PlanLimit,
  SessionId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Clock, Effect, Layer, Result, Stream, Struct } from "effect";
import { TestClock } from "effect/testing";
import { AT, C, CID, HOST, LEAD, planned } from "../../engine/constellation.testing.ts";
import { usageLimitOf } from "../../engine/limits.ts";
import { decideSession } from "../../engine/session.ts";
import {
  claudeUsageSnapshot,
  emptyClaudeLimitContext,
  fromRateLimitEvent,
} from "../../harness/limits/claude.ts";
import { PlanLimitSink } from "../../services.ts";
import { EventStore } from "../../store/EventStore.ts";
import { UsageIndexLive } from "../../usage/UsageIndex.ts";
import { UsageIndex } from "../../usage/service.ts";
import { UsageSessions } from "../../usage/sessions.ts";
import { fixtureHost } from "../../usage/testing.ts";
import { session } from "../delivery/testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { constellationGitLayer } from "../transfers/index.ts";
import { prepareWorkerAttempts } from "../transfers/prepareWorkers.ts";
import { resetOf, reachedWindows } from "./limitWindows.ts";
import { checkPairQuotas } from "./quota.ts";
import { paired } from "./quota.testing.ts";

const codex = { harness: "codex", model: "gpt-5.3-codex-spark" };

const RESET = "2026-10-01T07:00:00.000Z";

const reached = (patch: Partial<PlanLimit> = {}) =>
  PlanLimit.make({
    account: null,
    source: "harness",
    harness: "codex",
    provider: "codex",
    status: "reached",
    kind: "weekly",
    scope: "GPT-5.3 Spark",
    windowMinutes: 10_080,
    usedPercent: 100,
    plan: null,
    resetsAt: RESET,
    observedAt: AT,
    ...patch,
  });

test("a paired dispatch refuses the reached second pair before preparing any worker", async () => {
  const graph = planned([paired]).graph;

  const usage = Layer.succeed(UsageIndex)({
    planLimits: Effect.succeed([]),
    cachedPlanLimits: Effect.succeed([reached()]),
    changes: () => Stream.empty,
    query: () => Effect.die("dispatch must not refresh usage"),
    responses: () => Effect.die("not used"),
    refresh: () => Effect.die("dispatch must not refresh usage"),
  });

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const clock = yield* TestClock.make();
        yield* clock.setTime(Date.parse(AT));

        yield* Effect.gen(function* () {
          const store = yield* EventStore;
          yield* store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                ...decideSession(undefined, { type: "session.fork", session: session(LEAD) })
                  .events,
                DomainEvent.cases.ConstellationStarted.make({
                  constellationId: CID,
                  revision: graph.revision,
                  constellation: graph,
                }),
              ]),
          });

          const refused = yield* Effect.flip(
            prepareWorkerAttempts(
              C.Dispatch.make({
                constellationId: CID,
                tasks: [
                  { taskId: paired.id, worker: WorkerPlacement.cases.New.make({ hostId: HOST }) },
                ],
              }),
              yield* store.model,
              CommandId.make("dispatch"),
              {
                defaultWorker: () => WorkerPlacement.cases.New.make({ hostId: HOST }),
                prepareSession: () => Effect.die("a refusal cannot allocate a session"),
              }
            )
          );

          expect(refused.findings).toHaveLength(1);
          expect(refused.findings[0]?.code).toBe("E-PLAN-LIMIT");
          expect(refused.findings[0]?.message).toContain(
            `S1-2 (Codex · ${codex.model}) reached its weekly plan limit until ${RESET}`
          );
          expect((yield* store.model).constellations.get(CID)?.graph.attempts).toEqual([]);
        }).pipe(Effect.provideService(Clock.Clock, clock));
      })
    ).pipe(
      Effect.provide(
        constellationGitLayer(":memory:").pipe(
          Layer.provideMerge(EventStore.layerSqlite(":memory:"))
        )
      ),
      Effect.provide(usage)
    )
  );
});

test("quota applies to the seat's provider, model scope, and current reset window, not another account", () => {
  const limits = [
    reached({ resetsAt: AT }),
    reached({ scope: "GPT-5.2" }),
    reached({ scope: null, account: "another-account" }),
    reached({ scope: null, provider: "claude", harness: "claude" }),
    reached({ scope: null, usedPercent: 95, status: "warning" }),
    reached(),
  ];

  const relevant = reachedWindows(codex, limits, Date.parse(AT));
  expect(relevant).toEqual([limits.at(-1)!]);
  expect(resetOf(relevant)).toBe(RESET);
  expect(resetOf([...relevant, reached({ scope: null, resetsAt: null })])).toBeNull();
});

const NOW = "2026-12-08T10:15:00.000Z";

const preflight = (taskId: string, limits: ReadonlyArray<PlanLimit>, existing?: AgentSession) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const record = planned([paired]);
        const task = record.graph.tasks.find((task) => task.id === taskId)!;
        const clock = yield* TestClock.make();
        yield* clock.setTime(Date.parse(NOW));

        return yield* Effect.result(checkPairQuotas(record, [{ task, existing }])).pipe(
          Effect.provideService(Clock.Clock, clock),
          Effect.provide(Layer.mock(UsageIndex)({ cachedPlanLimits: Effect.succeed(limits) }))
        );
      })
    )
  );

const existingAtLimit = (limitResetsAt: string | null) =>
  AgentSession.make(
    Struct.assign(session(SessionId.make("existing-review"), "codex"), {
      model: codex.model,
      state: "limited" as const,
      limitResetsAt,
    })
  );

test.each(["2026-12-08T10:00:00.000Z", NOW])(
  "an Existing hold with reset %s does not refuse preflight at or after that reset",
  async (reset) => {
    expect(Result.isSuccess(await preflight("S1-2", [], existingAtLimit(reset)))).toBe(true);
  }
);

test.each(["2026-12-08T11:00:00.000Z", null])(
  "an Existing hold with reset %s still refuses preflight",
  async (reset) => {
    const outcome = await preflight("S1-2", [], existingAtLimit(reset));
    expect(Result.isFailure(outcome) && outcome.failure.findings[0]?.code).toBe("E-PLAN-LIMIT");
  }
);

const maxFiveHour = reached({
  harness: "claude",
  provider: "claude",
  kind: "five-hour",
  scope: null,
  windowMinutes: 300,
  plan: "max",
  observedAt: "2026-12-08T09:00:00.000Z",
  resetsAt: "2026-12-08T11:00:00.000Z",
});

const ultraWeekly = reached({
  harness: "claude",
  provider: "claude",
  scope: null,
  status: "ok",
  usedPercent: 20,
  plan: "ultra",
  observedAt: "2026-12-08T10:00:00.000Z",
  resetsAt: "2026-12-12T11:00:00.000Z",
});

test("a newer Ultra reading prevents a stale Max five-hour window from refusing preflight", async () => {
  expect(Result.isSuccess(await preflight("S1-1", [maxFiveHour, ultraWeekly]))).toBe(true);
});

test("a passed five-hour reset does not refuse preflight without a new reading", async () => {
  const expired = PlanLimit.make({ ...maxFiveHour, resetsAt: NOW });
  expect(Result.isSuccess(await preflight("S1-1", [expired]))).toBe(true);
});

test("an expired Existing hold does not bypass a currently reached window", async () => {
  const weekly = reached({ resetsAt: "2026-12-12T11:00:00.000Z", observedAt: NOW });
  const outcome = await preflight("S1-2", [weekly], existingAtLimit(NOW));
  expect(Result.isFailure(outcome) && outcome.failure.findings[0]?.message).toContain(
    "reached its weekly plan limit"
  );
});

test("a failed Ultra Turn cannot inherit the reset of a Max five-hour window", () => {
  const input = {
    error: "You've hit your limit",
    hint: undefined,
    harness: "claude",
    model: "sonnet",
    now: NOW,
  };

  expect(usageLimitOf({ ...input, limits: [maxFiveHour, ultraWeekly] })).toEqual({
    resetsAt: null,
  });
  expect(
    usageLimitOf({
      ...input,
      limits: [
        maxFiveHour,
        PlanLimit.make({ ...ultraWeekly, status: "reached", usedPercent: 100 }),
      ],
    })
  ).toEqual({ resetsAt: ultraWeekly.resetsAt });
});

test("a Spark scope applies to Codex Spark but not base Codex or another provider's Spark", () => {
  const spark = reached({ resetsAt: "2026-12-12T11:00:00.000Z", observedAt: NOW });
  const now = Date.parse(NOW);

  expect(reachedWindows(codex, [spark], now)).toEqual([spark]);
  expect(reachedWindows({ ...codex, model: "gpt-5.3-codex" }, [spark], now)).toEqual([]);
  expect(
    reachedWindows({ harness: "fx", model: "another/gpt-5.3-codex-spark" }, [spark], now, [
      "codex",
      "another",
    ])
  ).toEqual([]);
});

const HIT_LIMIT = {
  error: "You've hit your limit",
  hint: undefined,
  harness: "claude",
  model: "sonnet",
} as const;

const reachedUltraWeekly = PlanLimit.make({ ...ultraWeekly, status: "reached", usedPercent: 100 });

const exhaustedClaude = (id: SessionId, limits: ReadonlyArray<PlanLimit>, hint?: string) => {
  const at = "2026-12-08T09:30:00.000Z";

  const limit = usageLimitOf({
    ...HIT_LIMIT,
    limits,
    now: at,
    hint: hint ? { resetsAt: hint } : undefined,
  });

  const idle = AgentSession.make(Struct.assign(session(id, "claude"), { model: "sonnet" }));
  const created = decideSession(undefined, { type: "session.fork", session: idle });
  const turn = newTurn(idle, "Review", at, `${id}:turn`);
  const working = decideSession(created.next.context.record!, { type: "turn.send", turn });

  const ended = decideSession(working.next.context.record!, {
    type: "harness.turnEnded",
    turnId: turn.id,
    status: "failed",
    error: HIT_LIMIT.error,
    checkpoint: null,
    limit,
    at,
  });

  return [...created.events, ...working.events, ...ended.events];
};

test("an Existing hold inferred only from Max five-hour limits is re-evaluated after reopening on Ultra", async () => {
  const host = fixtureHost();

  try {
    const layer = EventStore.layerSqlite(join(host.root, "events.sqlite"));
    const id = SessionId.make("max-to-ultra");
    const fromHarness = SessionId.make("direct-harness-hold");
    const mixed = SessionId.make("mixed-hold");
    const weeklyMax = PlanLimit.make({ ...maxFiveHour, kind: "weekly", windowMinutes: 10_080 });
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              ...exhaustedClaude(id, [maxFiveHour]),
              ...exhaustedClaude(fromHarness, [maxFiveHour], maxFiveHour.resetsAt!),
              ...exhaustedClaude(mixed, [maxFiveHour, weeklyMax]),
            ]),
        });
      }).pipe(Effect.provide(layer))
    );

    const model = await Effect.runPromise(
      Effect.flatMap(EventStore, (store) => store.model).pipe(Effect.provide(layer))
    );

    const existing = model.sessions.get(id)!.session;
    expect([existing.state, existing.limitResetsAt]).toEqual(["limited", maxFiveHour.resetsAt]);
    expect(Result.isSuccess(await preflight("S1-1", [ultraWeekly], existing))).toBe(true);

    for (const hold of [
      model.sessions.get(fromHarness)!.session,
      model.sessions.get(mixed)!.session,
    ]) {
      const result = await preflight("S1-1", [ultraWeekly], hold);
      expect(Result.isFailure(result) && result.failure.findings[0]?.message).toContain(
        "has an interrupted turn"
      );
    }

    const weekly = await preflight("S1-1", [reachedUltraWeekly], existing);
    expect(Result.isFailure(weekly) && weekly.failure.findings[0]?.message).toContain(
      "reached its weekly plan limit"
    );
    const other = PlanLimit.make({ ...ultraWeekly, account: "another" });
    expect(Result.isFailure(await preflight("S1-1", [other], existing))).toBe(true);
  } finally {
    host.cleanup();
  }
});

test("an unattributed legacy hold still refuses an Existing seat even when its reset matches old Max", async () => {
  const legacy = AgentSession.make(
    Struct.assign(session(SessionId.make("legacy-max"), "claude"), {
      model: "sonnet",
      state: "limited" as const,
      limitResetsAt: maxFiveHour.resetsAt,
    })
  );

  const outcome = await preflight("S1-1", [maxFiveHour, ultraWeekly], legacy);

  expect(Result.isFailure(outcome) && outcome.failure.findings[0]?.message).toContain(
    "has an interrupted turn"
  );
});

test("planless Claude updates after restart do not resurrect Max limits or outrank newer named evidence", async () => {
  const host = fixtureHost();

  try {
    const layer = UsageIndexLive({ dbPath: join(host.root, "usage.sqlite"), env: host.env }).pipe(
      Layer.provide(
        Layer.succeed(UsageSessions)({
          current: Effect.succeed([]),
          history: Effect.succeed([]),
          activity: Stream.empty,
        })
      )
    );

    const context = emptyClaudeLimitContext();

    const snapshot = claudeUsageSnapshot(
      {
        subscription_type: "ultra",
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: null, resets_at: null },
          seven_day: { utilization: 20, resets_at: ultraWeekly.resetsAt },
        },
      },
      ultraWeekly.observedAt,
      context
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const sink = yield* PlanLimitSink;
        yield* sink.report(maxFiveHour);

        if (snapshot.noFiveHour !== undefined) yield* sink.noFiveHour(snapshot.noFiveHour);

        for (const row of snapshot.limits) yield* sink.report(row);
      }).pipe(Effect.provide(layer))
    );
    const eventAt = "2026-12-08T10:10:00.000Z";

    const late = fromRateLimitEvent(
      {
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          rateLimitType: "five_hour",
          utilization: 1,
          resetsAt: Date.parse(maxFiveHour.resetsAt!) / 1000,
          unifiedWindows: {
            seven_day: { utilization: 0.21, resetsAt: Date.parse(ultraWeekly.resetsAt!) / 1000 },
          },
        },
      },
      eventAt,
      emptyClaudeLimitContext()
    );

    const apply = (rows: ReadonlyArray<PlanLimit>) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sink = yield* PlanLimitSink;

          for (const row of rows) yield* sink.report(row);
          const index = yield* UsageIndex;

          return yield* index.cachedPlanLimits!;
        }).pipe(Effect.provide(layer))
      );

    await apply(late);
    const limits = await apply([]);
    expect(limits.find((limit) => limit.kind === "weekly")).toMatchObject({
      usedPercent: 21,
      observedAt: eventAt,
    });
    expect(Result.isSuccess(await preflight("S1-1", limits))).toBe(true);
    expect(usageLimitOf({ ...HIT_LIMIT, limits, now: NOW })).toEqual({ resetsAt: null });

    const maxAgain = PlanLimit.make({ ...maxFiveHour, observedAt: "2026-12-08T10:05:00.000Z" });
    await apply([maxAgain]);
    const reloaded = await apply([]);
    expect(reloaded.find((limit) => limit.kind === "five-hour")?.observedAt).toBe(eventAt);
    const result = await preflight("S1-1", reloaded);
    expect(Result.isFailure(result) && result.failure.findings[0]?.message).toContain(
      "reached its five-hour plan limit"
    );
  } finally {
    host.cleanup();
  }
});

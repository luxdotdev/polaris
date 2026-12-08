import { expect, test } from "bun:test";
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
import { EventStore } from "../../store/EventStore.ts";
import { UsageIndex } from "../../usage/service.ts";
import { session } from "../delivery/testing.ts";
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

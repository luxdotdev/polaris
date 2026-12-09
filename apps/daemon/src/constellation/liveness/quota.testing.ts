import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { expect } from "bun:test";
import {
  AgentSession,
  Attempt,
  PlanLimit,
  Constellation,
  HostId,
  RemoteWorkerAssignment,
  TaskDefinition,
  TaskId,
  TaskSweep,
  type SessionId,
} from "@polaris/protocol";
import { Clock, Context, Effect, Layer, Struct } from "effect";
import { TestClock } from "effect/testing";
import { AT, HOST, planned } from "../../engine/constellation.testing.ts";
import { usageLimitOf } from "../../engine/limits.ts";
import { decideSession } from "../../engine/session.ts";
import { tempDir } from "../../engine/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { HostResources } from "../../resources/service.ts";
import { EventStore } from "../../store/EventStore.ts";
import { UsageIndex, type QuotaSnapshot } from "../../usage/service.ts";
import { session } from "../delivery/testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { checkPairQuotas } from "./quota.ts";
import { ConstellationHarness } from "../composition/attachments.ts";
import { ConstellationOwner } from "../runtime.ts";
import { RemoteWorkers } from "../transfers/assignments.ts";
import { remoteWorkingAttemptsLayer } from "../transfers/remoteWorking.ts";
import { TransferStorage } from "../transfers/storage.ts";

export const paired = new TaskDefinition({
  id: TaskId.make("S1"),
  kind: "task",
  title: "Review the parser",
  deps: [],
  brief: "Compare what each worker checked.",
  sweep: TaskSweep.cases.Paired.make({
    scope: "parser",
    pairs: [
      { harness: "claude", model: "sonnet" },
      { harness: "codex", model: "gpt-5.3-codex-spark" },
    ],
  }),
});

export const loadLegacyHold = Effect.fnUntraced(function* (filename: string) {
  yield* Effect.scoped(Layer.build(EventStore.layerSqlite(filename)));
  using db = new Database(filename);
  db.exec(readFileSync(new URL("./fixtures/legacyQuotaHold.sql", import.meta.url), "utf8"));
});

export const retiredMirror = Effect.fnUntraced(function* (attempt: Attempt) {
  const layers = Layer.mergeAll(
    TransferStorage.layer(join(tempDir(), "transfers.sqlite")),
    McpTokens.layer(join(tempDir(), "tokens.sqlite")),
    Layer.mock(HostResources)({}),
    Layer.succeed(ConstellationOwner)(HOST)
  );

  const services = yield* Layer.build(layers);
  const storage = Context.get(services, TransferStorage);

  const retired = RemoteWorkerAssignment.make({
    graph: Constellation.make(
      Struct.assign(planned([paired]).graph, {
        hostId: HostId.make("remote-owner"),
        state: "running" as const,
        attempts: [Attempt.make(Struct.assign(attempt, { state: "lost" as const }))],
      })
    ),
    attemptId: attempt.id,
    repoPath: "/tmp",
  });

  yield* storage.assign(retired);
  const unused = () => Effect.die("a retired remote assignment must not run");

  const mount = Effect.gen(function* () {
    const workers = yield* Layer.build(
      remoteWorkingAttemptsLayer({
        prepare: unused,
        start: unused,
        resume: unused,
        failed: unused,
      }).pipe(Layer.provide(Layer.succeedContext(services)))
    );

    yield* Context.get(workers, RemoteWorkers).assigned(retired);
    expect(
      (yield* storage.assignmentsForSession(attempt.sessionId)).map((a) => a.attemptId)
    ).toEqual([attempt.id]);
  });

  // Older Engines consulted this callback for remote history; supply their real persisted index.
  const harness = {
    ...(yield* ConstellationHarness),
    workerHistory: (id: SessionId) => storage.hasAssignmentsForSession?.(id) !== false,
  };

  return { harness, mount };
});

export const RESET = "2026-10-01T07:00:00.000Z";

export const reached = (patch: Partial<PlanLimit> = {}) =>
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

export const maxFiveHour = reached({
  harness: "claude",
  provider: "claude",
  kind: "five-hour",
  scope: null,
  windowMinutes: 300,
  plan: "max",
  observedAt: "2026-12-08T09:00:00.000Z",
  resetsAt: "2026-12-08T11:00:00.000Z",
});

export const ultraWeekly = reached({
  harness: "claude",
  provider: "claude",
  scope: null,
  status: "ok",
  usedPercent: 20,
  plan: "ultra",
  observedAt: "2026-12-08T10:00:00.000Z",
  resetsAt: "2026-12-12T11:00:00.000Z",
});

export const HIT_LIMIT = {
  error: "You've hit your limit",
  hint: undefined,
  harness: "claude",
  model: "sonnet",
} as const;

export const reachedUltraWeekly = PlanLimit.make({
  ...ultraWeekly,
  status: "reached",
  usedPercent: 100,
});

export const exhaustedClaude = (
  id: SessionId,
  limits: ReadonlyArray<PlanLimit>,
  hint?: string | null
) => {
  const at = "2026-12-08T09:30:00.000Z";

  const limit = usageLimitOf({
    ...HIT_LIMIT,
    limits,
    now: at,
    hint: hint === undefined ? undefined : { resetsAt: hint },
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

export const NOW = "2026-12-08T10:15:00.000Z";

export const preflight = (
  taskId: string,
  limits: ReadonlyArray<PlanLimit>,
  existing?: AgentSession,
  plans: QuotaSnapshot["plans"] = []
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const record = planned([paired]);
        const task = record.graph.tasks.find((task) => task.id === taskId)!;
        const clock = yield* TestClock.make();
        yield* clock.setTime(Date.parse(NOW));

        return yield* Effect.result(checkPairQuotas(record, [{ task, existing }])).pipe(
          Effect.provideService(Clock.Clock, clock),
          Effect.provide(
            Layer.mock(UsageIndex)(
              plans.length === 0
                ? { cachedPlanLimits: Effect.succeed(limits) }
                : { cachedQuota: Effect.succeed({ limits, plans }) }
            )
          )
        );
      })
    )
  );

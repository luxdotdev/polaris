import { expect, test } from "bun:test";
import { CommandId, DomainEvent, PlanLimit, WorkerPlacement } from "@polaris/protocol";
import { Clock, Effect, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { AT, C, CID, HOST, LEAD, planned } from "../../engine/constellation.testing.ts";
import { decideSession } from "../../engine/session.ts";
import { EventStore } from "../../store/EventStore.ts";
import { UsageIndex } from "../../usage/service.ts";
import { session } from "../delivery/testing.ts";
import { constellationGitLayer } from "../transfers/index.ts";
import { prepareWorkerAttempts } from "../transfers/prepareWorkers.ts";
import { resetOf, reachedWindows } from "./limitWindows.ts";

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

import { paired } from "./quota.testing.ts";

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

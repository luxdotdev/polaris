import { expect, test } from "bun:test";
import { join } from "node:path";
import { AgentSession, CommandId, DomainEvent, SessionId, TurnId } from "@polaris/protocol";
import {
  Context,
  Effect,
  Exit,
  Latch,
  Layer,
  Predicate,
  Result,
  Scope,
  Stream,
  Struct,
} from "effect";
import { TestClock } from "effect/testing";
import { CID, draft, planned } from "../../engine/constellation.testing.ts";
import { HostLoad, HostResources } from "../../resources/index.ts";
import { PlanLimitSink } from "../../services.ts";
import { EventStore } from "../../store/EventStore.ts";
import { UsageIndexLive } from "../../usage/UsageIndex.ts";
import { readQuota, UsageIndex } from "../../usage/service.ts";
import { UsageSessions } from "../../usage/sessions.ts";
import { fixtureHost } from "../../usage/testing.ts";
import { startAttempt } from "../composition/workers.ts";
import { ConstellationSessionEffects } from "../delivery/inputs.ts";
import { session, world } from "../delivery/testing.ts";
import { ConstellationRuntime } from "../runtime.ts";
import { workingAttemptsLayer } from "../working.ts";
import { checkPairQuotas } from "./quota.ts";
import { NOW, paired, reachedUltraWeekly, ultraWeekly } from "./quota.testing.ts";

const checkSlotYield = async (boundary: "readiness" | "commit") => {
  const host = fixtureHost();

  try {
    const record = planned([paired]);
    const task = record.graph.tasks.find(({ id }) => id === "S1-1")!;
    const attempt = draft(task.id);
    const id = attempt.sessionId;
    const command = CommandId.make(`${attempt.id}:start`);

    const clean = AgentSession.make(
      Struct.assign(session(id, "claude"), { state: "dormant" as const, model: "sonnet" })
    );

    let acquisitions = 0;
    let weeklyReads = 0;
    let injected = false;
    const sawQuotaBlock = Latch.makeUnsafe(false);
    const briefSent = Latch.makeUnsafe(false);
    const w = world(join(host.root, "events.sqlite"), { onRun: () => briefSent.open });

    const usage = UsageIndexLive({ dbPath: join(host.root, "usage.sqlite"), env: host.env }).pipe(
      Layer.provide(
        Layer.succeed(UsageSessions)({
          current: Effect.succeed([]),
          history: Effect.succeed([]),
          activity: Stream.empty,
        })
      )
    );

    await w.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const store = yield* EventStore;
        const runtime = yield* ConstellationRuntime;
        const effects = yield* ConstellationSessionEffects;
        const index = yield* UsageIndex;
        const sink = yield* PlanLimitSink;

        const resourceContext = yield* Layer.build(
          HostResources.layer.pipe(
            Layer.provide(Layer.succeed(EventStore)(store)),
            Layer.provide(Layer.succeed(HostLoad)({ sample: () => ({ load: 0, cores: 1 }) }))
          )
        );

        const resources = Context.get(resourceContext, HostResources);
        yield* resources.setWorkerCap(CommandId.make("one-worker"), 1);
        yield* sink.report(ultraWeekly);
        expect(Result.isSuccess(yield* Effect.result(checkPairQuotas(record, [{ task }])))).toBe(
          true
        );
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionCreated.make({ session: clean }),
              DomainEvent.cases.ConstellationStarted.make({
                constellationId: CID,
                revision: record.graph.revision,
                constellation: record.graph,
              }),
              DomainEvent.cases.AttemptStarted.make({
                constellationId: CID,
                revision: record.graph.revision + 1,
                attempt,
              }),
            ]),
        });
        const graph = (yield* store.model).constellations.get(CID)!.graph;

        const measuredIndex = UsageIndex.of({
          ...index,
          cachedQuota: readQuota(index).pipe(
            Effect.tap(({ limits }) =>
              Effect.sync(() => {
                if (
                  limits.some((row) => row.kind === "weekly" && row.status === "reached") &&
                  ++weeklyReads === (boundary === "readiness" ? 1 : 2)
                )
                  sawQuotaBlock.openUnsafe();
              })
            )
          ),
        });

        const startupContext =
          yield* Effect.context<Effect.Services<ReturnType<typeof startAttempt>>>();

        const start = startAttempt(graph, attempt).pipe(
          Effect.provideService(UsageIndex, measuredIndex),
          Effect.provideService(ConstellationSessionEffects, {
            ...effects,
            retire: () =>
              Effect.suspend(() => {
                if (boundary !== "commit" || injected) return Effect.void;
                injected = true;

                return sink.report(reachedUltraWeekly);
              }),
          }),
          Effect.provide(startupContext),
          Effect.orDie
        );

        const bundle = yield* Layer.build(
          workingAttemptsLayer({
            runtime,
            acquireWorker: (sid) =>
              resources.acquireWorker(sid).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    acquisitions++;
                  })
                ),
                Effect.orDie
              ),
            startWorker: () => start,
            resumeWorker: () => start,
            failed: () => Effect.die("startup failed instead of waiting"),
          }).pipe(Layer.provide(Layer.succeed(EventStore)(store)))
        );

        if (boundary === "readiness") yield* sink.report(reachedUltraWeekly);
        yield* Context.get(bundle, ConstellationRuntime).resumeWorking();
        yield* sawQuotaBlock.await;
        expect(yield* store.hasCommandReceipt(command)).toBe(false);
        expect(w.turns).toHaveLength(0);
        const paused = yield* store.model;
        expect(paused.sessions.get(id)!.session.state).toBe("dormant");
        expect(
          paused.constellations.get(CID)?.graph.attempts.find(({ id }) => id === attempt.id)?.state
        ).toBe("working");

        const sibling = yield* Scope.fork(yield* Effect.scope);
        const siblingId = SessionId.make("sibling");
        const siblingAcquired = Latch.makeUnsafe(false);
        yield* resources
          .acquireWorker(siblingId)
          .pipe(Effect.andThen(siblingAcquired.open), Scope.provide(sibling), Effect.forkChild);
        yield* siblingAcquired.await;
        expect(acquisitions).toBe(1);

        const queued = yield* store.subscribe({
          filter: (item) =>
            Predicate.isTagged(item, "Event") &&
            Predicate.isTagged(item.envelope.event, "ResourceLeaseQueued") &&
            item.envelope.event.sessionId === id,
        });

        yield* sink.report(ultraWeekly);
        yield* Stream.runHead(queued);
        expect(yield* store.hasCommandReceipt(command)).toBe(false);
        expect(w.turns).toHaveLength(0);
        yield* Scope.close(sibling, Exit.void);
        yield* briefSent.await;
        expect(acquisitions).toBe(2);
        expect(yield* store.hasCommandReceipt(command)).toBe(true);
        expect(w.turns.map(({ id }) => id)).toEqual([TurnId.make(command)]);
      }).pipe(Effect.provide(usage))
    );
  } finally {
    host.cleanup();
  }
};

test("a New worker yields its Host slot when weekly quota is reached before readiness", () =>
  checkSlotYield("readiness"));

test("a New worker yields its Host slot when weekly quota is reached before the first Turn commits", () =>
  checkSlotYield("commit"));

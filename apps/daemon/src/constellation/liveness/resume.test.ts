import { join } from "node:path";
import { expect, test } from "bun:test";
import {
  CommandId,
  DomainEvent,
  PlanOperation,
  SessionId,
  TaskId,
  WorkerPlacement,
  Workspace,
} from "@polaris/protocol";
import { Clock, Duration, Effect, Exit, Layer, Scope, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { AT, C, CID, LEAD, WS, ctx, draft } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { CONTINUE_PROMPT } from "../../engine/decider.ts";
import { Engine } from "../../engine/Engine.ts";
import { decideSession } from "../../engine/session.ts";
import {
  engineLayer,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { EventStore } from "../../store/EventStore.ts";
import { registerWorkerAdmission } from "../../resources/workerAdmission.ts";
import { session } from "../delivery/testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { decideConstellationJournal } from "../journal.ts";
import { ConstellationRuntime } from "../runtime.ts";
import { workingAttemptsLayer } from "../working.ts";
import { paired } from "./quota.testing.ts";

const worker = draft(TaskId.make("S1-1"), "seat", SessionId.make("pair-worker"));

const resetMs = 60_000;

const resetAt = new Date(resetMs).toISOString();

const seed = Effect.fnUntraced(function* (id: SessionId) {
  const store = yield* EventStore;

  const plan = decideConstellation(
    undefined,
    C.Plan.make({
      constellationId: CID,
      start: { workspaceId: WS, leadSessionId: LEAD, name: "seats" },
      operations: [PlanOperation.cases.Add.make({ task: paired })],
    }),
    ctx()
  );

  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: Workspace.make({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: false,
            worktreeRoot: "/tmp/worktrees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...decideSession(undefined, { type: "session.fork", session: session(id, "claude") })
          .events,
        ...plan.events,
      ]),
  });
});

const assign = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const decision = decideConstellation(
        model.constellations.get(CID),
        C.Dispatch.make({
          constellationId: CID,
          tasks: [
            {
              taskId: worker.taskId,
              worker: WorkerPlacement.cases.Existing.make({ sessionId: worker.sessionId }),
            },
          ],
        }),
        ctx({ attempts: [worker] })
      );

      expect(decision.rejection).toBeNull();

      return Effect.succeed(decision.events);
    },
  });
});

const begin = Effect.fnUntraced(function* (id: SessionId) {
  const store = yield* EventStore;
  const record = (yield* store.model).sessions.get(id)!;

  const turn = newTurn(
    record.session,
    "Check the parser",
    new Date().toISOString(),
    id === LEAD ? "lead-brief" : `${worker.id}:start`
  );

  yield* store.commit({
    commandId: CommandId.make(turn.id),
    decide: () => Effect.succeed(decideSession(record, { type: "turn.send", turn }).events),
  });
  yield* (yield* Engine).runCommittedTurn(turn, turn.prompt);

  return turn.id;
});

const scenario = (seat: "lead" | "pair" | "stopped-pair" | "mirrored-worker") =>
  Effect.scoped(
    Effect.gen(function* () {
      const clock = yield* TestClock.make();
      let armed = false;
      const driver = makeFakeDriver("claude");

      const timed = {
        ...clock,
        sleep: (delay: Duration.Duration) => {
          if (Duration.toMillis(delay) === resetMs) armed = true;

          return clock.sleep(delay);
        },
      };

      const built = yield* Layer.build(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [driver],
        }).pipe(Layer.provide(Layer.succeed(Clock.Clock)(timed)))
      );

      yield* Effect.gen(function* () {
        const id = seat === "lead" ? LEAD : worker.sessionId;
        const slots = yield* Semaphore.make(1);
        let held = 0;
        let requests = 0;

        const acquire = () =>
          Effect.uninterruptibleMask((restore) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                requests++;
              }).pipe(
                Effect.andThen(restore(slots.take(1))),
                Effect.tap(() =>
                  Effect.sync(() => {
                    held++;
                  })
                )
              ),
              () =>
                Effect.sync(() => {
                  held--;
                }).pipe(Effect.andThen(slots.release(1)))
            )
          ).pipe(Effect.asVoid);

        const store = yield* EventStore;
        yield* seed(id);

        if (seat === "mirrored-worker") {
          yield* registerWorkerAdmission(
            store,
            id,
            yield* Scope.Scope,
            acquire(),
            Effect.succeed(false),
            () => "mirrored"
          );
        } else if (seat !== "lead") {
          yield* assign;

          const layer = yield* Layer.build(
            workingAttemptsLayer({
              runtime: yield* ConstellationRuntime,
              acquireWorker: acquire,
              startWorker: () => Effect.void,
              resumeWorker: () => Effect.void,
              failed: () => Effect.void,
            }).pipe(Layer.provide(Layer.succeed(EventStore)(store)))
          );

          yield* Effect.provide(ConstellationRuntime, layer).pipe(
            Effect.flatMap((runtime) => runtime.resumeWorking())
          );
          yield* waitUntil(() => held === 1);
        }

        const turnId = yield* begin(id);
        yield* waitUntil(() => driver.latest(id)?.turns.length === 1);
        driver.latest(id)!.emit(
          HarnessEvent.TurnEnded({
            turnId,
            status: "failed",
            error: "Usage limit reached",
            limit: { resetsAt: resetAt },
          })
        );

        const limited = yield* waitFor(
          (model) => model.sessions.get(id)?.session.state === "limited"
        );

        expect(limited.sessions.get(id)?.turns.at(-1)?.status).toBe("interrupted");
        expect(limited.sessions.get(id)?.session.resumeAtReset).toBe(false);
        yield* waitUntil(() => armed);
        yield* clock.adjust(resetMs - 1);
        expect(driver.latest(id)!.turns).toHaveLength(1);

        let borrowed: Scope.Closeable | undefined;

        if (seat === "pair" || seat === "stopped-pair") {
          // A different worker could use the slot. The pair keeps its Attempt and must rejoin FIFO.
          yield* waitUntil(() => held === 0);
          expect(limited.constellations.get(CID)?.graph.attempts[0]).toMatchObject({
            id: worker.id,
            state: "working",
          });
          borrowed = yield* Scope.fork(yield* Scope.Scope);
          yield* Scope.provide(
            Effect.acquireRelease(slots.take(1), () => slots.release(1)),
            borrowed
          );
        }

        yield* clock.adjust(1);

        if (borrowed !== undefined) yield* waitUntil(() => requests === 2);

        if (seat === "stopped-pair") {
          yield* store.commit({
            commandId: null,
            decide: (model) =>
              Effect.succeed(
                decideConstellationJournal(
                  model.constellations.get(CID)!,
                  { type: "settle", attemptId: worker.id, outcome: "lost", reason: "stopped" },
                  ctx()
                ).events
              ),
          });
        }

        if (borrowed !== undefined) {
          expect(driver.latest(id)!.turns).toHaveLength(1);
          yield* Scope.close(borrowed, Exit.void);
        }

        if (seat === "stopped-pair") {
          expect((yield* store.model).sessions.get(id)?.session.state).toBe("limited");
          expect(driver.latest(id)!.turns).toHaveLength(1);

          return;
        }

        yield* waitUntil(() => driver.latest(id)?.turns.length === 2);
        expect(driver.latest(id)!.turns[1]).toMatchObject({ turnId, prompt: CONTINUE_PROMPT });

        if (seat !== "lead") expect(held).toBe(1);
      }).pipe(Effect.provide(built));
    })
  );

test.each(["lead", "pair", "stopped-pair", "mirrored-worker"] as const)(
  "%s follows its usage reset and Host admission",
  (seat) => Effect.runPromise(scenario(seat))
);

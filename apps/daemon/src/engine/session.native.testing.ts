import {
  type AttemptId,
  PlanOperation,
  ReviewAction,
  WorkerPlacement,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, Exit, Scope } from "effect";
import { registerWorkerAdmission } from "../resources/workerAdmission.ts";
import type { EventStore } from "../store/EventStore.ts";
import { A, B, C, CID, LEAD, ctx, draft, task } from "./constellation.testing.ts";
import { decideConstellation } from "./constellation.ts";
import { type ModelOptions, SESSION } from "./session.testing.ts";

/** Change the real assignment or its controller on either side of the native admission check. */
export const nativeWorkerFixture = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  workspaceId: WorkspaceId,
  scope: Scope.Scope,
  worker: NonNullable<ModelOptions["nativeWorker"]>
) {
  const attempt = draft(A, worker.owner === null ? worker.assigned : worker.owner, SESSION);
  const context = ctx({ attempts: [attempt] });

  const commit = (command: Parameters<typeof decideConstellation>[1], as = context) =>
    store.commit({
      commandId: null,
      decide: (model) => {
        const decision = decideConstellation(model.constellations.get(CID), command, as);

        if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection));

        return Effect.succeed(decision.events);
      },
    });

  yield* commit(
    C.Plan.make({
      constellationId: CID,
      start: { name: "native", workspaceId, leadSessionId: LEAD },
      operations: [A, B].map((id) => PlanOperation.cases.Add.make({ task: task(id) })),
    })
  );

  const assign = commit(
    C.Dispatch.make({
      constellationId: CID,
      tasks: [{ taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: SESSION }) }],
    })
  );

  const admissionScope = yield* Scope.fork(scope);

  const stop = () =>
    commit(
      C.Review.make({
        constellationId: CID,
        attemptId: attempt.id,
        revision: attempt.revision,
        action: ReviewAction.cases.Stop.make({ reason: "retire seat" }),
      })
    );

  const hold = Effect.fnUntraced(function* (attemptId: AttemptId, mirrored: boolean) {
    const controller = yield* registerWorkerAdmission(
      store,
      SESSION,
      admissionScope,
      Effect.void,
      Effect.succeed(false),
      () => ({ attemptId, mirrored, eligible: true })
    ).pipe(Effect.orDie);

    yield* controller.ensure;
  });

  if (worker.owner === null) {
    const before = Effect.gen(function* () {
      const prior = (yield* store.model).sessions.get(SESSION)?.turns.at(-1);

      if (prior?.workerAttemptId !== null)
        throw new Error("expected a quota-stopped standalone Turn");
      yield* assign;

      if (worker.pinned !== null) yield* hold(worker.pinned, false);
    });

    return {
      before,
      after: Effect.suspend(stop).pipe(Effect.andThen(Scope.close(admissionScope, Exit.void))),
    };
  }

  yield* assign;
  yield* hold(worker.owner, false);

  const before = Effect.gen(function* () {
    const prior = (yield* store.model).sessions.get(SESSION)?.turns.at(-1);

    if (prior?.workerAttemptId !== attempt.id)
      throw new Error("expected a quota-stopped worker Turn");

    if (worker.pinned === worker.owner) {
      yield* commit(
        C.WorkerBlock.make({
          constellationId: CID,
          attemptId: attempt.id,
          reason: "waiting for dependency",
          on: [B],
        }),
        ctx({ binding: { kind: "session", sessionId: SESSION } })
      );

      return;
    }

    yield* stop();

    // Either the prior controller hasn't heard Stop yet, or a replacement already holds its own slot.
    if (worker.pinned !== null) yield* hold(worker.pinned, true);
  });

  return { before, after: Effect.void };
});

import {
  type AttemptId,
  PlanOperation,
  ReviewAction,
  WorkerPlacement,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, type Scope } from "effect";
import { registerWorkerAdmission } from "../resources/workerAdmission.ts";
import type { EventStore } from "../store/EventStore.ts";
import { A, B, C, CID, LEAD, ctx, draft, task } from "./constellation.testing.ts";
import { decideConstellation } from "./constellation.ts";
import { SESSION } from "./session.testing.ts";

/** Keep the controller alive across Review Stop so its ready slot cannot mask a stale graph. */
export const nativeWorkerFixture = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  workspaceId: WorkspaceId,
  scope: Scope.Scope,
  worker: { readonly owner: AttemptId; readonly pinned: AttemptId | null }
) {
  const attempt = draft(A, worker.owner, SESSION);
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
  yield* commit(
    C.Dispatch.make({
      constellationId: CID,
      tasks: [{ taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: SESSION }) }],
    })
  );

  const hold = Effect.fnUntraced(function* (attemptId: AttemptId, mirrored: boolean) {
    const controller = yield* registerWorkerAdmission(
      store,
      SESSION,
      scope,
      Effect.void,
      Effect.succeed(false),
      () => ({ attemptId, mirrored, eligible: true })
    );

    yield* controller.ensure;
  });

  yield* hold(worker.owner, false);

  return Effect.gen(function* () {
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

    yield* commit(
      C.Review.make({
        constellationId: CID,
        attemptId: attempt.id,
        revision: attempt.revision,
        action: ReviewAction.cases.Stop.make({ reason: "retire seat" }),
      })
    );

    // Either the prior controller hasn't heard Stop yet, or a replacement already holds its own slot.
    if (worker.pinned !== null) yield* hold(worker.pinned, true);
  });
});

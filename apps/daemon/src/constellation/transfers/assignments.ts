import {
  type Attempt,
  type AttemptId,
  type ConstellationId,
  type PreparedWorktree,
  type RemotePlacementRequest,
  RemoteWorkerAssignment,
  type ConstellationTransferError,
} from "@polaris/protocol";
import { Context, Effect, Layer, Semaphore } from "effect";
import { ConstellationOwner } from "../runtime.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { placedFor } from "./ownPlacement.ts";
import { TransferStorage } from "./storage.ts";
import { waitBriefly } from "../cleanup/background.ts";
import { cleanupConstellationWorktrees, cleanupEligible } from "./cleanup.ts";
import { constellationRef } from "../../git/constellationBundles.ts";
import { transferError } from "../worktrees.ts";
import { assignmentAttempt } from "./outbox.ts";

export interface RemoteWorkerHooks {
  /** Allocate/restore the Session through its machine; preparation must not start a Turn. */
  readonly prepare: (
    request: RemotePlacementRequest,
    prepared: PreparedWorktree
  ) => Effect.Effect<Attempt, ConstellationTransferError>;
  /** Start only after the owner has committed AttemptStarted; settled mirrors close working scopes. */
  readonly assigned: (
    assignment: RemoteWorkerAssignment
  ) => Effect.Effect<void, ConstellationTransferError>;
  /** After Session recovery, reacquire working scopes and rebuild attachments without a first Turn. */
  readonly claimed: (attemptId: AttemptId) => Effect.Effect<void>;
  readonly resume: (
    assignment: RemoteWorkerAssignment
  ) => Effect.Effect<void, ConstellationTransferError>;
  /** Start a stalled assigned worker's startup again; false when it isn't that Constellation's or stalled here. */
  readonly restartStartup?: (
    constellationId: ConstellationId,
    attemptId: AttemptId
  ) => Effect.Effect<boolean>;
}

export class RemoteWorkers extends Context.Reference<RemoteWorkerHooks>(
  "polaris/constellation/RemoteWorkers",
  {
    defaultValue: () => ({
      prepare: () =>
        Effect.fail(transferError("E-UNAVAILABLE", "Remote Session preparation is not mounted")),
      assigned: () => Effect.void,
      claimed: () => Effect.void,
      resume: () => Effect.void,
    }),
  }
) {}

export class RemoteAssignments extends Context.Service<
  RemoteAssignments,
  {
    readonly set: (
      assignment: RemoteWorkerAssignment
    ) => Effect.Effect<void, ConstellationTransferError>;
    readonly resumeWorking: () => Effect.Effect<void, ConstellationTransferError>;
  }
>()("polaris/constellation/RemoteAssignments") {
  static readonly layer = Layer.effect(
    RemoteAssignments,
    Effect.gen(function* () {
      const storage = yield* TransferStorage;
      const store = yield* EventStore;
      const hooks = yield* RemoteWorkers;
      const hostId = yield* ConstellationOwner;
      const scope = yield* Effect.scope;

      const context = yield* Effect.context<
        EventStore | TransferStorage | ConstellationWorktrees
      >();

      // One at a time: the revision check, the write and the worker callback stay in order (ENG-1451).
      const serial = yield* Semaphore.make(1);

      /** Stores the assignment and starts its worker; null when a newer revision is stored. */
      const mirror = Effect.fnUntraced(function* (assignment: RemoteWorkerAssignment) {
        const attempt = assignment.graph.attempts.find((a) => a.id === assignment.attemptId);

        if (
          attempt === undefined ||
          attempt.hostId !== hostId ||
          assignment.graph.hostId === hostId
        )
          return yield* transferError(
            "E-AUTHORITY",
            "The assignment does not belong to this remote worker Host"
          );
        const assignments = yield* storage.assignments;

        const own = (yield* store.model).constellations.get(assignment.graph.id)?.graph;

        // V-8: this Host's own graph, or the first assignment, fixes the Constellation's owner Host.
        if (
          (own !== undefined && own.hostId !== assignment.graph.hostId) ||
          assignments.some(
            (a) => a.graph.id === assignment.graph.id && a.graph.hostId !== assignment.graph.hostId
          )
        )
          return yield* transferError("E-ASSIGNMENT", "A Constellation's owner Host cannot change");

        const previous = assignments.find((a) => a.attemptId === assignment.attemptId);

        if (previous !== undefined) {
          const prior = assignmentAttempt(previous);

          if (
            prior.sessionId !== attempt.sessionId ||
            prior.hostId !== attempt.hostId ||
            prior.taskId !== attempt.taskId ||
            previous.graph.id !== assignment.graph.id
          )
            return yield* transferError("E-ASSIGNMENT", "An Attempt's identity cannot change");

          if (previous.graph.revision > assignment.graph.revision) return null;
        }

        const placement = (yield* storage.placements).find((p) =>
          placedFor(p, assignment.graph.id, attempt)
        );

        const repoPath = placement?.prepared.repoPath ?? assignment.repoPath;
        yield* storage.assign(
          new RemoteWorkerAssignment({
            graph: assignment.graph,
            attemptId: assignment.attemptId,
            repoPath,
          })
        );
        // Persist before callback; an interrupted callback is retried by the next owner Snapshot.
        yield* hooks.assigned(assignment);

        return repoPath;
      }, serial.withPermits(1));

      return RemoteAssignments.of({
        // Cleanup runs outside the permit, so its git holds up no other assignment (V-5).
        set: Effect.fnUntraced(function* (assignment) {
          const repoPath = yield* mirror(assignment);

          if (repoPath !== null && cleanupEligible(assignment.graph))
            yield* waitBriefly(
              cleanupConstellationWorktrees(
                assignment.graph,
                repoPath,
                hostId,
                constellationRef(assignment.graph.id, null)
              ).pipe(
                Effect.provide(context),
                // Logged too: past the wait nobody else hears of it.
                Effect.tapCause((cause) => Effect.logWarning("Worktree cleanup failed", cause))
              ),
              scope
            );
        }),
        resumeWorking: Effect.fnUntraced(function* () {
          for (const assignment of yield* storage.assignments) {
            if (
              (assignmentAttempt(assignment).state === "working" ||
                assignmentAttempt(assignment).state === "blocked") &&
              assignment.graph.state !== "completed" &&
              assignment.graph.state !== "archived"
            )
              yield* hooks.resume(assignment);
          }
        }, serial.withPermits(1)),
      });
    })
  );
}

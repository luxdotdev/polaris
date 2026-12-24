import {
  type AttemptId,
  ConstellationCommand,
  ConstellationOutboxEntry,
  ConstellationOutboxPacket,
  type PlanLimit,
  type RemoteAttemptEnd,
  type SessionId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { unfinishedAttempt } from "../delivery/failures.ts";
import { capacityResetsAt, classifyFailure } from "../failureKind.ts";
import { ConstellationOwner } from "../runtime.ts";
import { assignmentAttempt } from "./outbox.ts";
import { TransferStorage } from "./storage.ts";

/** A capacity failure's end with its reset time, which only the worker's own Host can read. */
export const withResetTime = Effect.fnUntraced(function* (
  end: RemoteAttemptEnd,
  sessionId: SessionId,
  limits: Effect.Effect<ReadonlyArray<PlanLimit>>
) {
  if (end.outcome !== "failed" || classifyFailure(end.reason) !== "capacity") return end;
  const session = (yield* (yield* EventStore).model).sessions.get(sessionId)?.session;

  if (session === undefined) return end;
  const resetsAt = capacityResetsAt(session.harness, yield* limits, new Date().toISOString());

  return { ...end, resetsAt } satisfies RemoteAttemptEnd;
});

/**
 * Tell the Lead's Host that this Host's worker can't go on, once per Attempt; the owner settles it.
 * An owner from before `ended` applies the WorkerBlock instead, so its Lead still reads the reason.
 */
export const reportAttemptEnd = Effect.fn("Constellation.reportAttemptEnd")(function* (
  attemptId: AttemptId,
  end: RemoteAttemptEnd
) {
  const storage = yield* TransferStorage;
  const hostId = yield* ConstellationOwner;
  const assignment = (yield* storage.assignments).find((a) => a.attemptId === attemptId);

  if (assignment === undefined) return;
  const { graph } = assignment;
  const attempt = assignmentAttempt(assignment);
  const id = `${hostId}:${attemptId}:ended`;

  // A queued Claim is the Attempt's result: the owner reviews it, whatever became of the worker.
  if (
    !unfinishedAttempt(graph, attempt) ||
    (yield* storage.claimedAttempts).has(attemptId) ||
    (yield* storage.existing(id)) !== null
  )
    return;

  yield* storage.enqueue(
    ConstellationOutboxPacket.make({
      entry: ConstellationOutboxEntry.make({
        id,
        constellationId: graph.id,
        ownerHostId: graph.hostId,
        workerHostId: hostId,
        sessionId: attempt.sessionId,
        attemptId,
        command: ConstellationCommand.cases.WorkerBlock.make({
          constellationId: graph.id,
          attemptId,
          on: [],
          reason: `${end.reason}. Stop this Attempt and dispatch again.`,
        }),
      }),
      claimProbe: null,
      recordedChecks: [],
      ended: end,
    })
  );
});

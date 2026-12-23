import {
  type AttemptId,
  ConstellationCommand,
  ConstellationOutboxEntry,
  ConstellationOutboxPacket,
  type RemoteAttemptEnd,
} from "@polaris/protocol";
import { Effect } from "effect";
import { unfinishedAttempt } from "../delivery/failures.ts";
import { ConstellationOwner } from "../runtime.ts";
import { assignmentAttempt } from "./outbox.ts";
import { TransferStorage } from "./storage.ts";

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

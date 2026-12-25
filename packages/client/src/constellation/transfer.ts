import {
  type Constellation,
  type ConstellationOutboxPacket,
  type HostId,
  RemotePlacementResponse,
  RemoteWorkerAssignment,
  type RemotePlacementRequest,
  WorktreeRequest,
  ConstellationTransferError,
  type UserAccessRequired,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { LiveSession } from "../HostConnection.ts";

/**
 * A transfer is carried only between the two Hosts it names (V-8), as their connections answered
 * in `hello`.
 */
const requireHosts = (
  named: { readonly owner: HostId; readonly worker?: HostId },
  owner: LiveSession,
  worker: LiveSession
) =>
  named.owner === owner.host.hostId &&
  (named.worker === undefined || named.worker === worker.host.hostId)
    ? Effect.void
    : Effect.fail(
        new ConstellationTransferError({
          code: "E-OWNER",
          message: "The transfer names another Host than the one it was read from or goes to",
          retryable: false,
        })
      );

/** A receipt reaches the owner before the bundle; only the fully fetched Claim is acknowledged. */
export const relayOutboxPacket = Effect.fnUntraced(function* (
  worker: LiveSession,
  owner: LiveSession,
  packet: ConstellationOutboxPacket
) {
  const { ownerHostId, workerHostId } = packet.entry;
  yield* requireHosts({ owner: ownerHostId, worker: workerHostId }, owner, worker);
  const receipt = yield* owner.client["constellation.outbox.apply"]({ packet });

  if (
    Predicate.isTagged(receipt, "Applied") &&
    Predicate.isTagged(packet.entry.command, "WorkerClaim")
  ) {
    const command = packet.entry.command;

    const transfer = yield* worker.client["constellation.claim.export"]({
      constellationId: command.constellationId,
      attemptId: command.attemptId,
      head: command.claim.head,
    });

    if (transfer.transfer === "origin") {
      yield* owner.client["constellation.origin.import"]({
        constellationId: command.constellationId,
        attemptId: command.attemptId,
        head: command.claim.head,
        branch: transfer.branch,
      });
    } else {
      if (transfer.blobId === null)
        return yield* new ConstellationTransferError({
          code: "E-BLOB",
          message: "The worker did not provide its Claim bundle",
          retryable: true,
        });
      const blobId = yield* owner.blobs.offer(worker.blobs.takeStream(transfer.blobId));
      yield* owner.client["constellation.bundle.import"]({
        constellationId: command.constellationId,
        attemptId: command.attemptId,
        repoPath: "",
        head: transfer.head,
        ref: transfer.ref,
        blobId,
      });
    }
  }

  yield* worker.client["constellation.outbox.ack"]({ receipt });

  return receipt;
});

/** Reusable by remote Dispatch and linked send-back; neither side starts a Session here. */
export const prepareRemotePlacement = Effect.fnUntraced(function* (
  owner: LiveSession,
  worker: LiveSession,
  request: RemotePlacementRequest
) {
  yield* requireHosts(
    { owner: request.graph.hostId, worker: request.worker.hostId },
    owner,
    worker
  );
  const { repoPath } = yield* worker.client["constellation.repository.prepare"]({ request });

  const transfer = yield* owner.client["constellation.base.export"]({
    constellationId: request.graph.id,
    head: request.baseHead,
  });

  let blobId = null;

  if (transfer.transfer === "bundle") {
    if (transfer.blobId === null)
      return yield* new ConstellationTransferError({
        code: "E-BLOB",
        message: "The owner did not provide the base bundle",
        retryable: true,
      });
    blobId = yield* worker.blobs.offer(owner.blobs.takeStream(transfer.blobId));
  }

  yield* worker.client["constellation.base.import"]({
    graph: request.graph,
    repoPath,
    head: transfer.head,
    ref: transfer.ref,
    branch: transfer.branch,
    origin: transfer.origin,
    blobId,
  });

  const reportRefusal = (
    error:
      | ConstellationTransferError
      | UserAccessRequired
      | import("effect/rpc").RpcClientError.RpcClientError
  ) =>
    Predicate.isTagged(error, "ConstellationTransferError") && !error.retryable
      ? owner.client["constellation.placement.resolve"]({
          id: request.id,
          response: RemotePlacementResponse.cases.Failed.make({ error }),
        })
      : Effect.void;

  const prepared = yield* worker.client["constellation.worktree.prepare"]({
    request: WorktreeRequest.make({
      key: request.id,
      constellationId: request.graph.id,
      task: request.task,
      repoPath,
      leadPath: null,
      branchPrefix: request.graph.settings.branchPrefix ?? "polaris",
      base: request.baseHead,
      exactBase: request.worker.base === null ? undefined : true,
      worktree: request.worker.worktree,
      branch: request.worker.branch,
    }),
  }).pipe(Effect.tapError(reportRefusal));

  const attempt = yield* worker.client["constellation.worker.prepare"]({ request, prepared }).pipe(
    Effect.tapError(reportRefusal)
  );

  yield* owner.client["constellation.placement.resolve"]({
    id: request.id,
    response: RemotePlacementResponse.cases.Prepared.make({ attempt }),
  });

  return attempt;
});

/** Owner projections mirror assignments on their worker Host; they are never graph commits there. */
export const mirrorRemoteAssignments = Effect.fnUntraced(function* (
  graph: Constellation,
  worker: LiveSession,
  owner: LiveSession
) {
  yield* requireHosts({ owner: graph.hostId }, owner, worker);

  if (
    graph.state === "archived" ||
    graph.tasks.some(
      (t) =>
        t.kind === "gate" && graph.attempts.findLast((a) => a.taskId === t.id)?.state === "accepted"
    )
  )
    yield* fetchCleanupHead(graph, owner, worker);

  for (const attempt of graph.attempts) {
    if (attempt.hostId !== worker.host.hostId) continue;
    yield* worker.client["constellation.assignment.set"]({
      assignment: RemoteWorkerAssignment.make({
        graph,
        attemptId: attempt.id,
        repoPath: attempt.worktree,
      }),
    });
  }
});

export const relayRemoteDelivery = Effect.fnUntraced(function* (
  owner: LiveSession,
  worker: LiveSession,
  packet: import("@polaris/protocol").RemoteDeliveryPacket,
  currentOwner: () => LiveSession | undefined = () => owner
) {
  yield* requireHosts({ owner: packet.ownerHostId, worker: packet.workerHostId }, owner, worker);
  const receipt = yield* worker.client["constellation.delivery.apply"]({ packet });
  const connected = currentOwner();

  if (connected === undefined || connected.host.hostId !== packet.ownerHostId)
    return yield* new ConstellationTransferError({
      code: "E-OWNER",
      message: "The delivery owner is disconnected",
      retryable: true,
    });
  yield* connected.client["constellation.delivery.ack"]({ receipt });
});

const fetchCleanupHead = Effect.fnUntraced(function* (
  graph: Constellation,
  owner: LiveSession,
  worker: LiveSession
) {
  const assignments = yield* worker.client["constellation.assignment.list"]({});

  for (const repoPath of new Set(
    assignments.filter((a) => a.graph.id === graph.id).map((a) => a.repoPath)
  )) {
    const transfer = yield* owner.client["constellation.base.export"]({
      constellationId: graph.id,
      head: "HEAD",
    });

    const blobId =
      transfer.blobId === null
        ? null
        : yield* worker.blobs.offer(owner.blobs.takeStream(transfer.blobId));

    yield* worker.client["constellation.base.import"]({
      graph,
      repoPath,
      head: transfer.head,
      ref: transfer.ref,
      branch: transfer.branch,
      origin: transfer.origin,
      blobId,
    });
  }
});

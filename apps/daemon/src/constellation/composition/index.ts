import {
  type Attempt,
  type AttemptId,
  ConstellationTransferError,
  RemoteDeliveryPacket,
  WorkerPlacement,
} from "@polaris/protocol";
import { Context, Effect, Layer, Option, Predicate, Stream } from "effect";
import { frameLine } from "../delivery/framing.ts";
import { registerStartupGraphs } from "../../engine/sessionBoundary.ts";
import { Engine } from "../../engine/Engine.ts";
import { EventStore } from "../../store/EventStore.ts";
import { UsageIndex } from "../../usage/service.ts";
import { mcpHttp } from "../../mcp/http.ts";
import { startAttention } from "../attention.ts";
import { hostWorkingAttemptsLayer } from "../host.ts";
import {
  ConstellationOwner,
  ConstellationRuntime,
  type ConstellationRuntimeService,
} from "../runtime.ts";
import { Constellations } from "../service.ts";
import { archiveCompletedConstellations } from "../autoArchive.ts";
import { withHandoverPreparation } from "../handover/index.ts";
import {
  ConstellationDelivery,
  ConstellationRemoteDelivery,
  applyWorkerDelivery,
} from "../delivery/index.ts";
import { settleEndedAttempt } from "../delivery/failures.ts";
import { engineDeliveryLayer } from "../delivery/engine.ts";
import { startConstellationDelivery } from "../delivery/startup.ts";
import {
  constellationRelayLayer,
  prepareWorkerAttempts,
  remoteWorkingAttemptsLayer,
  RemoteAssignments,
  RemoteDeliveries,
  RemoteWorkerDelivery,
  TransferStorage,
  withRemoteWorkerCommands,
  withWorktreePreparation,
} from "../transfers/index.ts";
import { reportAttemptEnd, withResetTime } from "../transfers/endReport.ts";
import { HarnessRegistry } from "../../services.ts";
import { WorktreeSetupService } from "../setup/index.ts";
import { prepareSession } from "./prepare.ts";
import {
  startupState,
  startAttempt,
  startPendingAttempt,
  resumeAttempt,
  workerFailed,
} from "./workers.ts";
import { ConstellationHarness } from "./attachments.ts";
import { inspectionRunnerLayer } from "../inspection/runner.ts";
import { loopChecksLayer } from "../loop/host.ts";
import { loopRunnerLayer } from "../loop/runner.ts";
import { attachmentProvider } from "./provider.ts";
import { ConstellationRpcHandlers } from "../rpc.ts";
import { ConstellationTransferHandlers, ConstellationTransferRoot } from "../transfers/rpc.ts";
import { constellationGitLayer, resumeCleanups } from "../transfers/index.ts";
import { ConstellationLiveness } from "../liveness.ts";
import { ConstellationStatsService } from "../stats/index.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { loadHostInfo } from "../../transport/hostInfo.ts";
import { constellationTransferPath } from "./startup.ts";
import { REMOTE_INPUT_PAUSED, validateRemoteDelivery } from "./remoteDelivery.ts";

export { StartupAbandoned } from "./startupAbandoned.ts";

/** Observe completion of the per-Attempt resume callback, not its scheduling. */
export class ResumeAttemptObserved extends Context.Reference<
  ((id: AttemptId) => Effect.Effect<void>) | undefined
>("polaris/daemon/constellation/ResumeAttemptObserved", { defaultValue: () => undefined }) {}

const localRuntime = Layer.unwrap(
  Effect.gen(function* () {
    const owner = yield* ConstellationOwner;
    const store = yield* EventStore;
    const resumed = yield* ResumeAttemptObserved;

    const context = yield* Effect.context<
      | WorktreeSetupService
      | EventStore
      | import("../../services.ts").HarnessRegistry
      | import("../worktrees.ts").ConstellationWorktrees
      | import("../transfers/placements.ts").RemotePlacements
    >();

    const runtime: ConstellationRuntimeService = withHandoverPreparation({
      prepare: (_binding, command, model, id) =>
        prepareWorkerAttempts(command, model, id, {
          localBranchPrivacy: store.memoryPrivacy,
          defaultWorker: (graph) => WorkerPlacement.cases.New.make({ hostId: graph.hostId }),
          prepareSession: (input) => prepareSession(input, owner),
        }).pipe(
          Effect.provide(context),
          Effect.map((attempts) => ({
            attempts,
            newLeadSessionId: null,
            claimProbe: null,
            recordedChecks: [],
          }))
        ),
      resumeWorking: () => Effect.void,
      afterCommit: () => Effect.void,
    });

    return hostWorkingAttemptsLayer({
      runtime,
      startWorker: Effect.fnUntraced(function* (attempt: Attempt) {
        const graph = [...(yield* store.model).constellations.values()].find((r) =>
          r.graph.attempts.some((a) => a.id === attempt.id)
        )?.graph;

        if (graph !== undefined) return yield* startAttempt(graph, attempt);
      }),
      resumeWorker:
        resumed === undefined
          ? resumeAttempt
          : (attempt) => resumeAttempt(attempt).pipe(Effect.tap(() => resumed(attempt.id))),
      failed: (attempt, error) =>
        workerFailed(attempt, error, (end) => settleEndedAttempt(attempt.id, end)),
    });
  })
);

const runtime = Layer.effect(
  ConstellationRuntime,
  Effect.gen(function* () {
    return yield* withWorktreePreparation(yield* ConstellationRuntime);
  })
).pipe(Layer.provideMerge(localRuntime));

const remoteWorkers = Layer.unwrap(
  Effect.gen(function* () {
    const registry = yield* HarnessRegistry;
    const owner = yield* ConstellationOwner;
    const store = yield* EventStore;
    const setup = yield* WorktreeSetupService;
    const storage = yield* TransferStorage;
    const usage = yield* Effect.serviceOption(UsageIndex);
    const planLimits = Option.isSome(usage) ? usage.value.planLimits : Effect.succeed([]);
    registerStartupGraphs(
      store,
      (sessionId) =>
        Effect.map(storage.assignmentsForSession(sessionId), (assignments) =>
          assignments.map((a) => a.graph)
        ),
      storage.assignmentChanges,
      (sessionId) => storage.hasAssignmentsForSession?.(sessionId) !== false
    );

    const currentAssignment = (assignment: import("@polaris/protocol").RemoteWorkerAssignment) =>
      Effect.map(storage.assignments.pipe(Effect.orDie), (assignments) => {
        const current = assignments.find((a) => a.attemptId === assignment.attemptId);
        const attempt = current?.graph.attempts.find((a) => a.id === assignment.attemptId);

        return (
          current !== undefined &&
          attempt !== undefined &&
          current.graph.revision >= assignment.graph.revision &&
          startupState(current.graph, attempt)
        );
      });

    return remoteWorkingAttemptsLayer({
      prepare: (request, worktree) =>
        prepareSession(
          {
            key: request.id,
            worktreeSetup: request.worktreeSetup,
            forceSetup: request.forceSetup === true,
            graph: request.graph,
            task: request.task,
            worktree,
            placement:
              request.sessionId === null
                ? request.worker
                : WorkerPlacement.cases.Existing.make({ sessionId: request.sessionId }),
            previous: request.previous,
            leadPermissionMode: request.leadPermissionMode,
          },
          owner
        ).pipe(
          Effect.provideService(EventStore, store),
          Effect.provideService(HarnessRegistry, registry),
          Effect.provideService(WorktreeSetupService, setup),
          Effect.mapError(
            (error) =>
              new ConstellationTransferError({
                code:
                  error.findings.find((finding) => finding.code === "E-HARNESS-PERMISSIONS")
                    ?.code ?? "E-SESSION",
                message: error.findings.map((f) => frameLine(f.message)).join("; "),
                fix: error.findings.map((f) => frameLine(f.fix)).join(" "),
                retryable: false,
              })
          )
        ),
      start: (assignment) => {
        const attempt = assignment.graph.attempts.find((a) => a.id === assignment.attemptId);

        return attempt === undefined
          ? Effect.void
          : startAttempt(assignment.graph, attempt, () => currentAssignment(assignment));
      },
      // Existing remote Turns still wait for verified interruption/continued-Turn receipts.
      resume: (assignment) => {
        const attempt = assignment.graph.attempts.find((a) => a.id === assignment.attemptId);

        return attempt === undefined
          ? Effect.void
          : startPendingAttempt(assignment.graph, attempt, () =>
              currentAssignment(assignment)
            ).pipe(Effect.map((result) => (result === "paused" ? result : undefined)));
      },
      failed: (attempt, error) =>
        workerFailed(attempt, error, (end) =>
          withResetTime(end, attempt.sessionId, planLimits).pipe(
            Effect.flatMap((dated) => reportAttemptEnd(attempt.id, dated)),
            Effect.provideService(EventStore, store),
            Effect.provideService(TransferStorage, storage),
            Effect.provideService(ConstellationOwner, owner)
          )
        ),
    });
  })
);

const workerDelivery = Layer.effect(
  RemoteWorkerDelivery,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      EventStore | import("../delivery/inputs.ts").ConstellationSessionEffects
    >();

    const storage = yield* TransferStorage;

    return {
      apply: (packet: import("@polaris/protocol").RemoteDeliveryPacket) =>
        applyWorkerDelivery(packet, (_packet, model) =>
          Effect.gen(function* () {
            yield* validateRemoteDelivery(
              packet,
              model,
              yield* storage.assignments.pipe(Effect.orDie)
            );
          })
        ).pipe(
          Effect.provide(context),
          Effect.mapError(
            (error) =>
              new ConstellationTransferError({
                code: "E-DELIVERY",
                message: error.message,
                retryable:
                  Predicate.isTagged(error, "CommandRejected") &&
                  error.reason === REMOTE_INPUT_PAUSED,
              })
          )
        ),
    };
  })
);

const relay = constellationRelayLayer.pipe(
  Layer.provideMerge(
    Constellations.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(runtime, remoteWorkers, workerDelivery))
    )
  )
);

const remoteDelivery = Layer.effect(
  ConstellationRemoteDelivery,
  Effect.gen(function* () {
    const deliveries = yield* RemoteDeliveries;

    return {
      send: (packet) => deliveries.send(RemoteDeliveryPacket.make(packet)).pipe(Effect.orDie),
      expire: (constellationId, attemptId) =>
        deliveries.expire(constellationId, attemptId).pipe(Effect.orDie),
    };
  })
);

const delivery = ConstellationDelivery.layer.pipe(
  Layer.provideMerge(inspectionRunnerLayer),
  Layer.provideMerge(loopRunnerLayer.pipe(Layer.provide(loopChecksLayer))),
  Layer.provideMerge(remoteDelivery),
  Layer.provideMerge(relay)
);

/** All callbacks are captured before worker replay; no first Turn is submitted on resume. */
export const constellationServices = Layer.effectDiscard(
  Effect.gen(function* () {
    const commands = yield* withRemoteWorkerCommands(yield* Constellations);
    const engine = yield* Effect.serviceOption(Engine);

    const endpoint = yield* mcpHttp(
      commands,
      "stable",
      Option.isSome(engine) ? engine.value.requestSecret : undefined
    );

    if (endpoint.notifications !== null)
      yield* startAttention(yield* EventStore, endpoint.notifications);
    yield* (yield* ConstellationHarness).install(endpoint.origin, commands);
    const store = yield* EventStore;

    if (Option.isSome(engine))
      yield* engine.value.followAutoArchive(
        archiveCompletedConstellations(
          commands,
          Effect.map(store.model, (model) =>
            [...model.constellations.values()].map(({ graph }) => graph)
          ),
          yield* ConstellationOwner
        )
      );
    const assignments = yield* RemoteAssignments;
    const deliveries = yield* RemoteDeliveries;
    yield* startConstellationDelivery({
      runtime: yield* ConstellationRuntime,
      resumeRemote: assignments.resumeWorking().pipe(Effect.orDie),
      acknowledged: deliveries.acknowledged.pipe(Stream.orDie),
    });

    if (Option.isSome(engine)) yield* engine.value.refreshLimitResumes ?? Effect.void;
  })
).pipe(
  Layer.provideMerge(delivery),
  Layer.provideMerge(engineDeliveryLayer),
  Layer.provideMerge(attachmentProvider),
  Layer.provideMerge(WorktreeSetupService.layer)
);

/** Built once by the transport first-use loader using its existing Engine and base Context. */
export const constellationHandlers = (root: string) => {
  const owner = Layer.effect(
    ConstellationOwner,
    loadHostInfo(root).pipe(Effect.map((info) => info.hostId))
  );

  const base = Layer.mergeAll(
    // Before any service here can start a Turn in a worktree the last Daemon was removing.
    resumeCleanups.pipe(Layer.provideMerge(constellationGitLayer(constellationTransferPath(root)))),
    McpTokens.layer(`${root}/mcp.sqlite`),
    ConstellationLiveness.layer,
    Layer.succeed(ConstellationTransferRoot)(root)
  ).pipe(Layer.provideMerge(owner));

  return Layer.mergeAll(ConstellationRpcHandlers, ConstellationTransferHandlers).pipe(
    Layer.provide(
      Layer.mergeAll(ConstellationStatsService.layer, constellationServices).pipe(
        Layer.provideMerge(base)
      )
    )
  );
};

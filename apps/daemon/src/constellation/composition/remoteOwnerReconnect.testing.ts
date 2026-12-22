import {
  Attempt,
  CommandId,
  ConstellationAssignmentSet,
  ConstellationDeliveryApply,
  ConstellationDeliveryWatch,
  ConstellationOutboxWatch,
  ConstellationPlacementsWatch,
  ObserveConstellationConnection,
  SubscribeConstellation,
  DomainEvent,
  PlanOperation,
  ReviewAction,
  RemoteDeliveryPacket,
  WorkerPlacement,
  HostStreamItem,
  Sequence,
  constellationSummaryOf,
} from "@polaris/protocol";
import { Context, Effect, Layer, Stream, Struct, SubscriptionRef } from "effect";
import { RpcGroup, RpcTest } from "effect/rpc";
import {
  A,
  B,
  C,
  CID,
  LEAD,
  WS,
  ctx,
  draft,
  report,
  task,
} from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import type { ConstellationContext } from "../../engine/constellation.inputs.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationOwner, ConstellationRuntime } from "../runtime.ts";
import {
  ConstellationDelivery,
  ConstellationRemoteDelivery,
  ConstellationSessionEffects,
} from "../delivery/index.ts";
import { startConstellationDelivery } from "../delivery/startup.ts";
import { send, session, STANDALONE, WORKER, fakeWorkerAdmission } from "../delivery/testing.ts";
import type {
  ConnectionStatus,
  HostConnection,
  LiveSession,
} from "../../../../../packages/client/src/HostConnection.ts";
import { HostRegistry } from "../../../../../packages/client/src/HostRegistry.ts";
import { ConstellationRelay } from "../../../../../packages/client/src/constellation/relay.ts";
import type { fakeHost } from "../transfers/fakeHost.testing.ts";

export type TestHost = Effect.Success<ReturnType<typeof fakeHost>>;

export const command = Effect.fnUntraced(function* (
  host: TestHost,
  command: import("@polaris/protocol").ConstellationCommand,
  patch: Partial<ConstellationContext> = {}
) {
  yield* host.store.commit({
    commandId: CommandId.make(`fixture:${command._tag}:${(yield* host.store.model).sequence}`),
    decide: (model) => {
      const result = decideConstellation(
        model.constellations.get(CID),
        command,
        ctx({ hostId: host.host.hostId, commanded: true, ...patch })
      );

      return result.rejection === null
        ? Effect.succeed(result.events)
        : Effect.fail(result.rejection);
    },
  });
});

export const blockedPair = Effect.fnUntraced(function* (owner: TestHost, worker: TestHost) {
  yield* owner.store.commit({
    commandId: CommandId.make("lead"),
    decide: () =>
      Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: session(LEAD) })]),
  });
  yield* worker.store.commit({
    commandId: CommandId.make("worker"),
    decide: () =>
      Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: session(WORKER) })]),
  });
  yield* fakeWorkerAdmission(worker.store, WORKER);
  yield* send(WORKER).pipe(Effect.provideService(EventStore, worker.store));
  yield* command(
    owner,
    C.Plan.make({
      constellationId: CID,
      start: { name: "Reconnect", workspaceId: WS, leadSessionId: LEAD },
      operations: [A, B].map((id) => PlanOperation.cases.Add.make({ task: task(id) })),
    })
  );
  const attempt = Attempt.make(Struct.assign(draft(), { hostId: worker.host.hostId }));
  yield* command(
    owner,
    C.Dispatch.make({
      constellationId: CID,
      tasks: [{ taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: WORKER }) }],
    }),
    { attempts: [attempt] }
  );
  yield* command(
    owner,
    C.WorkerBlock.make({
      constellationId: CID,
      attemptId: attempt.id,
      on: [B],
      reason: "Wait for feed",
    }),
    { binding: { kind: "session", sessionId: WORKER } }
  );

  return attempt;
});

export const acceptFeed = Effect.fnUntraced(function* (owner: TestHost) {
  const feed = Attempt.make(
    Struct.assign(draft(B, "feed", STANDALONE), { hostId: owner.host.hostId })
  );

  yield* command(
    owner,
    C.Dispatch.make({
      constellationId: CID,
      tasks: [
        { taskId: B, worker: WorkerPlacement.cases.Existing.make({ sessionId: STANDALONE }) },
      ],
    }),
    { attempts: [feed] }
  );
  const claim = report(feed.branch, "feed-head");
  yield* command(owner, C.WorkerClaim.make({ constellationId: CID, attemptId: feed.id, claim }), {
    binding: { kind: "session", sessionId: STANDALONE },
    claimProbe: { branch: feed.branch, head: claim.head, dirtyPaths: [] },
  });
  yield* command(
    owner,
    C.Review.make({
      constellationId: CID,
      attemptId: feed.id,
      revision: 1,
      action: ReviewAction.cases.Accept.make({ mergedHead: claim.head, receipts: [] }),
    })
  );
});

export const startOwnerDelivery = Effect.fnUntraced(function* (owner: TestHost) {
  const service = yield* Layer.build(
    ConstellationDelivery.layer.pipe(
      Layer.provide(Layer.succeed(EventStore)(owner.store)),
      Layer.provide(Layer.succeed(ConstellationOwner)(owner.host.hostId)),
      Layer.provide(
        Layer.succeed(ConstellationRemoteDelivery)({
          send: (packet) =>
            owner.deliveries.send(RemoteDeliveryPacket.make(packet)).pipe(Effect.orDie),
        })
      ),
      Layer.provide(
        Layer.succeed(ConstellationSessionEffects)({
          canSteer: () => Effect.succeed(true),
          runTurn: () => Effect.void,
          steer: () => Effect.succeed(true),
          interrupt: () => Effect.void,
          retire: () => Effect.void,
        })
      )
    )
  );

  const delivery = Context.get(service, ConstellationDelivery);
  yield* startConstellationDelivery({
    runtime: Context.get(Context.empty(), ConstellationRuntime),
    acknowledged: owner.deliveries.acknowledged.pipe(Stream.orDie),
  }).pipe(Effect.provideService(ConstellationDelivery, delivery));

  return delivery;
});

const RetryRpcs = RpcGroup.make(
  ConstellationDeliveryWatch,
  ConstellationDeliveryApply,
  ConstellationOutboxWatch,
  ConstellationPlacementsWatch,
  SubscribeConstellation,
  ObserveConstellationConnection,
  ConstellationAssignmentSet
);

// One in-process relay pass reaches quiescence without waiting for a socket or a clock.
const localConnection = Effect.fnUntraced(function* (key: string, host: TestHost) {
  const model = yield* host.store.model;
  const capabilities = ["constellation"] as const;

  const status = yield* SubscriptionRef.make<ConnectionStatus>({
    state: "connected",
    failure: null,
    attempt: 0,
    since: 0,
    nextAttemptAt: null,
    host: host.host,
    capabilities,
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
  });

  const handlers = RetryRpcs.toLayer({
    "constellation.delivery.watch": () => host.deliveries.watch,
    "constellation.delivery.apply": ({ packet }) => host.deliveries.apply(packet),
    "constellation.outbox.watch": () => host.outbox.watch,
    "constellation.placements.watch": () => host.placements.watch,
    "constellation.subscribe": ({ constellationId, afterSequence }) =>
      host.graphs.subscribe({ kind: "user" }, constellationId, afterSequence),
    "constellation.connection": () => Effect.void,
    "constellation.assignment.set": ({ assignment }) => host.assignments.set(assignment),
  });

  const client = yield* RpcTest.makeClient(RetryRpcs).pipe(Effect.provide(handlers));

  const session = {
    host: host.host,
    capabilities,
    epoch: 1,
    // SAFETY: This refusal-only fixture supplies every RPC used on this path; unexpected calls fail.
    client: client as LiveSession["client"],
    blobs: {
      offer: () => Effect.die("unexpected blob offer"),
      take: () => Effect.die("unexpected blob take"),
      takeStream: () => Stream.die("unexpected blob stream"),
    },
  } satisfies LiveSession;

  return {
    key,
    name: key,
    status,
    changes: SubscriptionRef.changes(status),
    session: Effect.succeed(session),
    awaitSession: Effect.succeed(session),
    subscribeHost: Stream.make(
      HostStreamItem.cases.Snapshot.make({
        sequence: Sequence.make(model.sequence),
        workspaces: [],
        worktrees: [],
        sessions: [],
        constellations: [...model.constellations.values()].map((r) =>
          constellationSummaryOf(r.graph)
        ),
      })
    ),
    subscribeSession: () => Stream.die("unexpected Session subscription"),
    withBlob: () => Effect.die("unexpected withBlob"),
    retryNow: Effect.die("unexpected connection retry"),
  } satisfies HostConnection;
});

export const localRetryRelay = Effect.fnUntraced(function* (owner: TestHost, worker: TestHost) {
  const hosts = yield* SubscriptionRef.make<ReadonlyMap<string, HostConnection>>(
    new Map([
      ["owner", yield* localConnection("owner", owner)],
      ["worker", yield* localConnection("worker", worker)],
    ])
  );

  const context = yield* Layer.build(
    ConstellationRelay.layer.pipe(Layer.provide(Layer.mock(HostRegistry)({ hosts })))
  );

  return Context.get(context, ConstellationRelay);
});

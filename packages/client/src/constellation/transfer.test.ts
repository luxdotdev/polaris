import { expect, test } from "bun:test";
import {
  AttemptId,
  Constellation,
  ConstellationAssignmentSet,
  ConstellationCommand,
  ConstellationDeliveryWatch,
  ConstellationId,
  ConstellationOutboxEntry,
  ConstellationOutboxPacket,
  ConstellationOutboxWatch,
  ConstellationPlacementsWatch,
  ConstellationStreamItem,
  constellationSummaryOf,
  HostStreamItem,
  ObserveConstellationConnection,
  RemoteDeliveryInput,
  RemoteDeliveryPacket,
  RemotePlacementRequest,
  Sequence,
  SessionId,
  SubscribeConstellation,
  TaskDefinition,
  TaskId,
  WorkerPlacement,
  type HostId,
  type RemoteWorkerAssignment,
} from "@polaris/protocol";
import { Deferred, Effect, Layer, Stream, Struct, SubscriptionRef } from "effect";
import { RpcGroup, RpcTest } from "effect/rpc";
import type { ConnectionStatus, HostConnection, LiveSession } from "../HostConnection.ts";
import { HostRegistry } from "../HostRegistry.ts";
import { graph, hostInfo, OTHER, OWNER, WORKER } from "./graph.testing.ts";
import { ConstellationRelay } from "./relay.ts";
import {
  mirrorRemoteAssignments,
  prepareRemotePlacement,
  relayOutboxPacket,
  relayRemoteDelivery,
} from "./transfer.ts";

const session = (hostId: HostId, client: Partial<LiveSession["client"]> = {}): LiveSession => ({
  host: hostInfo(hostId),
  capabilities: ["constellation"],
  epoch: 1,
  // SAFETY: each test supplies every RPC its path may reach; any other call throws and fails it.
  client: client as LiveSession["client"],
  blobs: {
    offer: () => Effect.die("unexpected blob offer"),
    take: () => Effect.die("unexpected blob take"),
    takeStream: () => Stream.die("unexpected blob stream"),
  },
});

const outbox = ConstellationOutboxPacket.make({
  entry: ConstellationOutboxEntry.make({
    id: "entry",
    constellationId: ConstellationId.make("graph"),
    ownerHostId: OWNER,
    workerHostId: WORKER,
    sessionId: SessionId.make("a1"),
    attemptId: AttemptId.make("a1"),
    command: ConstellationCommand.cases.WorkerProgress.make({
      constellationId: ConstellationId.make("graph"),
      attemptId: AttemptId.make("a1"),
      note: "half way",
    }),
  }),
  claimProbe: null,
  recordedChecks: [],
});

const delivery = RemoteDeliveryPacket.make({
  id: "delivery",
  constellationId: ConstellationId.make("graph"),
  attemptId: AttemptId.make("a1"),
  ownerHostId: OWNER,
  workerHostId: WORKER,
  sessionId: SessionId.make("a1"),
  input: RemoteDeliveryInput.cases.Steer.make({ text: "go on" }),
});

const placement = RemotePlacementRequest.make({
  id: "placement",
  graph: graph("a1"),
  task: new TaskDefinition({
    id: TaskId.make("A"),
    title: "A",
    brief: "Build A",
    deps: [],
    kind: "task",
  }),
  worker: WorkerPlacement.cases.New.make({ hostId: WORKER }),
  sessionId: null,
  previous: null,
  baseHead: "base",
});

const transfers = {
  assignment: (owner: LiveSession, worker: LiveSession) =>
    mirrorRemoteAssignments(graph("a1"), worker, owner),
  placement: (owner: LiveSession, worker: LiveSession) =>
    prepareRemotePlacement(owner, worker, placement),
  report: (owner: LiveSession, worker: LiveSession) => relayOutboxPacket(worker, owner, outbox),
  delivery: (owner: LiveSession, worker: LiveSession) =>
    relayRemoteDelivery(owner, worker, delivery),
};

test.each([
  { name: "an assignment", kind: "assignment", from: OTHER, to: WORKER },
  { name: "a placement", kind: "placement", from: OTHER, to: WORKER },
  { name: "a placement", kind: "placement", from: OWNER, to: OTHER },
  { name: "a worker's report", kind: "report", from: OTHER, to: WORKER },
  { name: "a worker's report", kind: "report", from: OWNER, to: OTHER },
  { name: "a delivery", kind: "delivery", from: OTHER, to: WORKER },
  { name: "a delivery", kind: "delivery", from: OWNER, to: OTHER },
] as const)(
  "$name between owner and worker isn't carried between $from and $to (V-8)",
  async ({ kind, from, to }) => {
    const refused = await Effect.runPromise(
      Effect.flip<unknown, unknown, never>(transfers[kind](session(from), session(to)))
    );

    expect(refused).toMatchObject({ code: "E-OWNER", retryable: false });
  }
);

const RelayRpcs = RpcGroup.make(
  ConstellationAssignmentSet,
  ConstellationDeliveryWatch,
  ConstellationOutboxWatch,
  ConstellationPlacementsWatch,
  ObserveConstellationConnection,
  SubscribeConstellation
);

/** A connected Host whose Constellation feed is `items`, and what it is told to work on. */
const connection = Effect.fnUntraced(function* (
  hostId: HostId,
  items: Stream.Stream<ConstellationStreamItem>,
  assigned: (assignment: RemoteWorkerAssignment) => Effect.Effect<void>
) {
  const client = yield* RpcTest.makeClient(RelayRpcs).pipe(
    Effect.provide(
      RelayRpcs.toLayer({
        "constellation.assignment.set": ({ assignment }) => assigned(assignment),
        "constellation.connection": () => Effect.void,
        "constellation.delivery.watch": () => Stream.never,
        "constellation.outbox.watch": () => Stream.never,
        "constellation.placements.watch": () => Stream.never,
        "constellation.subscribe": () => items,
      })
    )
  );

  const live = session(hostId, client);

  const status = yield* SubscriptionRef.make<ConnectionStatus>({
    state: "connected",
    failure: null,
    attempt: 0,
    since: 0,
    nextAttemptAt: null,
    host: live.host,
    capabilities: live.capabilities,
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
  });

  return {
    key: hostId,
    name: hostId,
    status,
    changes: SubscriptionRef.changes(status),
    session: Effect.succeed(live),
    awaitSession: Effect.succeed(live),
    subscribeHost: Stream.make(
      HostStreamItem.cases.Snapshot.make({
        sequence: Sequence.make(1),
        workspaces: [],
        worktrees: [],
        sessions: [],
        constellations: hostId === WORKER ? [] : [constellationSummaryOf(graph("a1"))],
      })
    ),
    subscribeSession: () => Stream.die("unexpected Session subscription"),
    withBlob: () => Effect.die("unexpected withBlob"),
    retryNow: Effect.die("unexpected connection retry"),
  } satisfies HostConnection;
});

const snapshot = (sequence: number, constellation: Constellation) =>
  ConstellationStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(sequence),
    constellation,
    projections: [],
    proposals: [],
    progress: [],
    messages: [],
    digests: [],
    handovers: [],
  });

const unassigned = () => Effect.die("only the worker Host is told of an assignment");

test("a worker is told of a Constellation as its owner Host has it, whatever another Host sends (V-8)", async () => {
  const altered = Constellation.make(Struct.assign(graph("a1"), { name: "Altered", revision: 9 }));

  const claimed = Constellation.make(
    Struct.assign(graph("a1"), { name: "Claimed", hostId: OTHER, revision: 9 })
  );

  const last = Constellation.make(
    Struct.assign(graph("b1"), {
      id: ConstellationId.make("last"),
      name: "Last",
      hostId: OTHER,
    })
  );

  const told: Array<string> = [];

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const toldOf = {
          Build: yield* Deferred.make<void>(),
          Claimed: yield* Deferred.make<void>(),
          Last: yield* Deferred.make<void>(),
        };

        const assigned = ({ graph: { name } }: RemoteWorkerAssignment) =>
          Effect.gen(function* () {
            told.push(name);

            if (name === "Build" || name === "Claimed" || name === "Last")
              yield* Deferred.succeed(toldOf[name], undefined);
          });

        const after = (signal: Deferred.Deferred<void>, ...items: Array<ConstellationStreamItem>) =>
          Stream.fromEffect(Deferred.await(signal)).pipe(
            Stream.flatMap(() => Stream.fromIterable(items))
          );

        // Each graph follows what the worker was told of the one before, so it has its own pass.
        const later = after(toldOf.Build, snapshot(1, altered), snapshot(2, claimed)).pipe(
          Stream.concat(after(toldOf.Claimed, snapshot(3, last)))
        );

        const hosts = yield* SubscriptionRef.make<ReadonlyMap<string, HostConnection>>(
          new Map([
            [OWNER, yield* connection(OWNER, Stream.make(snapshot(1, graph("a1"))), unassigned)],
            [OTHER, yield* connection(OTHER, later, unassigned)],
            [WORKER, yield* connection(WORKER, Stream.never, assigned)],
          ])
        );

        yield* Layer.build(
          ConstellationRelay.layer.pipe(Layer.provide(Layer.mock(HostRegistry)({ hosts })))
        );
        yield* Deferred.await(toldOf.Last);
      })
    )
  );

  expect(told).not.toContain("Altered");
  // The pass that carries the last graph still carries the owner's beside the other Host's.
  expect(told.slice(0, told.indexOf("Last") + 1).slice(-3)).toEqual(["Build", "Claimed", "Last"]);
});

import { join } from "node:path";
import { tempDir } from "../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import {
  Attempt,
  Constellation,
  ConstellationOutboxEntry,
  ConstellationOutboxPacket,
  ConstellationRejected,
  ConstellationRelayReceipt,
  ConstellationResult,
  DomainEvent,
  HostId,
  RemoteWorkerAssignment,
  Turn,
} from "@polaris/protocol";
import { Effect, Layer, Struct } from "effect";
import { AT, C, CID, HOST, draft, planned, report } from "../engine/constellation.testing.ts";
import { McpTokens } from "../mcp/tokens.ts";
import { HostResources } from "../resources/service.ts";
import { registerWorkerAdmission, resetAdmissionOf } from "../resources/workerAdmission.ts";
import { EventStore } from "../store/EventStore.ts";
import { session } from "./delivery/testing.ts";
import { newTurn } from "./delivery/turns.ts";
import { ConstellationOwner } from "./runtime.ts";
import { RemoteWorkers } from "./transfers/assignments.ts";
import { remoteWorkingAttemptsLayer } from "./transfers/remoteWorking.ts";
import { TransferStorage } from "./transfers/storage.ts";

const attempt = draft();

const worker = session(attempt.sessionId);

const created = DomainEvent.cases.SessionCreated.make({ session: worker });

const graph = planned().graph;

const turnEvents = (index: number) => {
  const turn = Turn.make(Struct.assign(newTurn(worker, "Work", AT), { index }));

  return [
    DomainEvent.cases.TurnStarted.make({ turn }),
    DomainEvent.cases.TurnEnded.make({
      turn: Turn.make(Struct.assign(turn, { status: "completed" as const, endedAt: AT })),
    }),
  ];
};

const commit = (store: EventStore["Service"], events: ReadonlyArray<DomainEvent>) =>
  store.commit({ commandId: null, decide: () => Effect.succeed(events) });

const owners = Effect.fnUntraced(function* (store: EventStore["Service"]) {
  const events = yield* store.readEvents({
    after: 0,
    upTo: (yield* store.model).sequence,
    sessionId: worker.id,
  });

  return events.flatMap(({ event }) =>
    DomainEvent.guards.TurnStarted(event) ? [event.turn.workerAttemptId] : []
  );
});

test("TurnStarted sees local assignment and retirement earlier in its batch, independently of controller lifetime", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* commit(store, [
          created,
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: CID,
            revision: graph.revision,
            constellation: graph,
          }),
          DomainEvent.cases.AttemptStarted.make({
            constellationId: CID,
            revision: graph.revision + 1,
            attempt,
          }),
          ...turnEvents(0),
        ]);
        yield* registerWorkerAdmission(
          store,
          worker.id,
          yield* Effect.scope,
          Effect.void,
          Effect.succeed(false),
          () => ({ attemptId: attempt.id, mirrored: false, eligible: true })
        );
        yield* commit(store, [
          DomainEvent.cases.AttemptSettled.make({
            constellationId: CID,
            revision: graph.revision + 2,
            attemptId: attempt.id,
            attemptRevision: 1,
            outcome: "lost",
            reason: "Stopped",
          }),
          ...turnEvents(1),
        ]);
        expect(yield* owners(store)).toEqual([attempt.id, null]);
      })
    ).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  ));

test("a fresh Turn is stamped with the mirror assignment its commit admitted", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* commit(store, [created]);
      const replacement = draft(attempt.taskId, "replacement", worker.id);
      let current = attempt;
      store.setTurnAttemptSource?.(() => current.id);
      yield* store.commit({
        commandId: null,
        readTurnAssignment: worker.id,
        decide: (_, _protect, _staged, assigned) => {
          if (assigned !== attempt.id) return Effect.succeed([]);
          // A newer mirror must not replace the owner between the admission decision and its stamp.
          current = replacement;

          return Effect.succeed(turnEvents(0));
        },
      });
      yield* commit(store, turnEvents(1));
      expect(yield* owners(store)).toEqual([attempt.id, replacement.id]);
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  ));

const mirror = (current: Attempt, revision: number, previous: Attempt[] = []) =>
  RemoteWorkerAssignment.make({
    graph: Constellation.make(
      Struct.assign(graph, {
        revision,
        hostId: HostId.make("owner"),
        state: "running" as const,
        attempts: [...previous, current],
      })
    ),
    attemptId: current.id,
    repoPath: "/tmp",
  });

test("TurnStarted and reset eligibility read durable mirror changes before mount and before teardown", () => {
  const base = Layer.mergeAll(
    EventStore.layerSqlite(":memory:"),
    TransferStorage.layer(":memory:"),
    McpTokens.layer(join(tempDir(), "tokens.sqlite")),
    Layer.mock(HostResources)({ acquireWorker: () => Effect.void }),
    Layer.succeed(ConstellationOwner)(HOST)
  );

  const layer = remoteWorkingAttemptsLayer({
    prepare: () => Effect.die("unused"),
    start: () => Effect.void,
    resume: () => Effect.void,
    failed: () => Effect.die("unexpected failure"),
  }).pipe(Layer.provideMerge(base));

  return Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const storage = yield* TransferStorage;
      const workers = yield* RemoteWorkers;
      const active = mirror(attempt, 1);
      yield* storage.assign(active);
      yield* commit(store, [created, ...turnEvents(0)]);
      yield* workers.assigned(active);
      expect(resetAdmissionOf(store, worker.id)).toMatchObject({
        attemptId: attempt.id,
        eligible: true,
      });
      const lost = (a: Attempt) => Attempt.make(Struct.assign(a, { state: "lost" as const }));
      const replacement = draft(attempt.taskId, "replacement", worker.id);
      const next = mirror(replacement, 2, [lost(attempt)]);
      yield* storage.assign(next);
      expect(resetAdmissionOf(store, worker.id)).toBeNull();
      yield* commit(store, turnEvents(1));
      yield* workers.assigned(next);
      yield* storage.assign(mirror(lost(replacement), 3, [lost(attempt)]));
      expect(resetAdmissionOf(store, worker.id)).toBeNull();
      yield* commit(store, turnEvents(2));
      expect(yield* owners(store)).toEqual([attempt.id, replacement.id, null]);
    }).pipe(Effect.provide(layer))
  );
});

const packet = (id: string) =>
  ConstellationOutboxPacket.make({
    entry: ConstellationOutboxEntry.make({
      id,
      ownerHostId: HostId.make("owner"),
      workerHostId: HOST,
      constellationId: CID,
      sessionId: worker.id,
      attemptId: attempt.id,
      command: C.WorkerClaim.make({ constellationId: CID, attemptId: attempt.id, claim: report() }),
    }),
    claimProbe: null,
    recordedChecks: [],
  });

const refused = (id: string) =>
  ConstellationRelayReceipt.cases.Refused.make({
    id,
    rejection: new ConstellationRejected({ findings: [], graph: null, revision: 1 }),
  });

test("an Attempt stays retired while any pending or applied Claim survives redelivery and restart", async () => {
  const file = join(tempDir(), "transfers.sqlite");

  const run = (
    effect: Effect.Effect<
      void,
      import("@polaris/protocol").ConstellationTransferError,
      TransferStorage
    >
  ) => Effect.runPromise(effect.pipe(Effect.provide(TransferStorage.layer(file))));

  await run(
    Effect.gen(function* () {
      const storage = yield* TransferStorage;
      yield* storage.assign(mirror(attempt, 1));
      yield* storage.enqueue(packet("one"));
      yield* storage.enqueue(packet("one"));
      yield* storage.enqueue(packet("two"));
      yield* storage.ack(refused("one"));
      yield* storage.ack(refused("one"));
      expect(storage.currentMirror(worker.id, HOST)).toBeNull();
      yield* storage.ack(refused("two"));
      expect(storage.currentMirror(worker.id, HOST)?.attempt.id).toBe(attempt.id);
      yield* storage.enqueue(packet("three"));
      yield* storage.ack(
        ConstellationRelayReceipt.cases.Applied.make({
          id: "three",
          result: ConstellationResult.make({
            summary: "Queued",
            next: "Review",
            revision: 2,
            sequence: null,
          }),
        })
      );
    })
  );
  await run(
    Effect.gen(function* () {
      const storage = yield* TransferStorage;
      expect(storage.currentMirror(worker.id, HOST)).toBeNull();
    })
  );
});

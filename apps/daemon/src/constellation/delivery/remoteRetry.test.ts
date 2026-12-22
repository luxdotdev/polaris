import { expect, test } from "bun:test";
import { Attempt, CommandId, HostId, MessageTarget } from "@polaris/protocol";
import { Effect, Predicate, Queue, Stream, Struct } from "effect";
import { C, CID, HOST, draft } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { observeWorkerHost } from "../recovery.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationDelivery, type DeliveryInputObservation } from "./index.ts";
import { awaitDelivery, setup, WORKER, world } from "./testing.ts";

for (const retry of ["reconnect", "acknowledgement"] as const) {
  test(`a failed remote unblock retries on ${retry} without another graph event`, async () => {
    const remoteId = HostId.make("remote-worker");
    let sends = 0;
    const jobs = Effect.runSync(Queue.unbounded<DeliveryInputObservation>());

    const w = world(":memory:", {
      attempt: Attempt.make(Struct.assign(draft(), { hostId: remoteId })),
      onInputJob: (job) => Queue.offer(jobs, job).pipe(Effect.asVoid),
      remoteSend: () =>
        Effect.suspend(() => (++sends === 1 ? Effect.die("disconnected") : Effect.void)),
    });

    await w.run(
      Effect.gen(function* () {
        yield* setup();
        const graphs = yield* Constellations;
        const store = yield* EventStore;
        const delivery = yield* ConstellationDelivery;
        yield* graphs.command(
          { kind: "session", sessionId: WORKER },
          CommandId.make("block"),
          C.WorkerBlock.make({
            constellationId: CID,
            attemptId: draft().id,
            on: [],
            reason: "Need direction",
          })
        );
        yield* graphs.command(
          { kind: "user" },
          CommandId.make("message"),
          C.Message.make({
            constellationId: CID,
            target: MessageTarget.cases.Worker.make({ attemptId: draft().id }),
            text: "Continue",
          })
        );
        const [inputId] = (yield* store.model).constellations.get(CID)!.messages.keys();

        if (inputId === undefined) throw new Error("No remote input was queued");
        const expectedJob = { inputId, sessionId: WORKER };
        yield* delivery.start();
        yield* awaitDelivery();
        expect(yield* Queue.take(jobs)).toEqual({ ...expectedJob, phase: "registered" });
        expect(yield* Queue.take(jobs)).toEqual({ ...expectedJob, phase: "retired" });
        expect(sends).toBe(1);
        const model = yield* store.model;
        const before = model.sequence;
        expect(model.constellations.get(CID)!.graph.attempts[0]!.state).toBe("blocked");
        expect(model.constellations.get(CID)!.inputDeliveries.size).toBe(0);

        const feed = yield* store.subscribe({
          filter: (item) =>
            Predicate.isTagged(item, "Event") &&
            Predicate.isTagged(item.envelope.event, "OperatorMessageResolved") &&
            item.envelope.event.constellationId === CID &&
            item.envelope.event.id === inputId,
        });

        if (retry === "reconnect")
          yield* observeWorkerHost(remoteId, false).pipe(
            Effect.provideService(ConstellationOwner, HOST)
          );
        else yield* delivery.acknowledge("already-delivered", WORKER);
        expect(yield* Queue.take(jobs)).toEqual({ ...expectedJob, phase: "registered" });
        const [resolved] = yield* feed.pipe(Stream.take(1), Stream.runCollect);

        if (!Predicate.isTagged(resolved, "Event"))
          throw new Error("No input resolution committed");
        expect(yield* Queue.take(jobs)).toEqual({ ...expectedJob, phase: "retired" });
        yield* awaitDelivery(resolved.envelope.sequence);
        expect(sends).toBe(2);
        expect((yield* store.model).constellations.get(CID)!.graph.attempts[0]?.state).toBe(
          "working"
        );

        const events = yield* store.readConstellationEvents({
          constellationId: CID,
          after: before,
          upTo: (yield* store.model).sequence,
        });

        expect(events.map((e) => e.event._tag)).toEqual([
          "AttemptUnblocked",
          "WorkerInputDelivered",
          "OperatorMessageResolved",
        ]);
        yield* delivery.flush();
        expect(yield* Queue.size(jobs)).toBe(0);
        expect(sends).toBe(2);
      })
    );
  });
}

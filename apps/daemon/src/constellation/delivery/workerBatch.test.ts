import { expect, test } from "bun:test";
import { CommandId, MessageTarget, WorkerPlacement } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { A, B, C, CID, LEAD, draft, task } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { inputDeliveryKey } from "../../store/constellation.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, send, setup, STANDALONE, wait, WORKER, world } from "./testing.ts";

const snapshot = Effect.flatMap(EventStore, (store) =>
  Effect.map(store.model, (model) => model.constellations.get(CID)!)
);

const lead = { kind: "session" as const, sessionId: LEAD };

const sendToWorker = (attemptId: ReturnType<typeof draft>["id"], text: string) =>
  Effect.flatMap(Constellations, (graphs) =>
    graphs.command(
      lead,
      CommandId.make(text),
      C.Message.make({
        constellationId: CID,
        target: MessageTarget.cases.Worker.make({ attemptId }),
        text,
      })
    )
  );

test("worker inputs batch on a Gate's Lead Session without including Lead-role inputs", async () => {
  const gate = draft(A, "gate", LEAD);
  const w = world(":memory:", { attempt: gate, canSteer: false });
  const texts = Array.from({ length: 10 }, (_, i) => `Gate input ${i + 1}.`);
  const note = "A message for the Lead role only";

  await w.run(
    Effect.gen(function* () {
      yield* setup(undefined, undefined, [task(A, [], "gate")], LEAD);
      yield* send(LEAD, "Run the Gate");
      const graphs = yield* Constellations;
      const delivery = yield* ConstellationDelivery;
      yield* sendToWorker(gate.id, texts[0]!);
      yield* graphs.command(
        { kind: "user" },
        CommandId.make("lead-only"),
        C.Message.make({
          constellationId: CID,
          target: MessageTarget.cases.Lead.make({}),
          text: note,
        })
      );

      for (const text of texts.slice(1)) yield* sendToWorker(gate.id, text);
      yield* delivery.start();
      yield* delivery.flush();
      expect(w.turns).toHaveLength(0);
      yield* finish(LEAD);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      expect([...(w.prompts[0]?.match(/Gate input \d+\./g) ?? [])]).toEqual(texts);
      expect(w.prompts[0]).not.toContain(note);
      const graph = yield* snapshot;
      expect([...graph.messages.values()].map((m) => m.text)).toEqual([note]);
      expect(graph.inputDeliveries.size).toBe(texts.length);
    })
  );
});

test.each([false, true])(
  "the oldest 32 worker inputs stay together when an operator input arrives later (blocked: %s)",
  async (blocked) => {
    const peer = draft(B, "peer", STANDALONE);
    const w = world(":memory:", { canSteer: false, additionalAttempts: [peer] });
    const texts = Array.from({ length: 32 }, (_, i) => `Peer input ${i + 1}.`);
    const note = "Later operator input";

    await w.run(
      Effect.gen(function* () {
        yield* setup(undefined, "fx", [task(), task(B)]);
        const graphs = yield* Constellations;
        const delivery = yield* ConstellationDelivery;
        yield* graphs.command(
          { kind: "user" },
          CommandId.make("dispatch-peer"),
          C.Dispatch.make({
            constellationId: CID,
            tasks: [
              { taskId: B, worker: WorkerPlacement.cases.Existing.make({ sessionId: STANDALONE }) },
            ],
          })
        );
        yield* send(WORKER);

        for (const [index, text] of texts.entries())
          yield* graphs.command(
            { kind: "session", sessionId: STANDALONE },
            CommandId.make(text),
            C.WorkerMessage.make({
              constellationId: CID,
              attemptId: peer.id,
              to: A,
              text: index === 0 ? `${text}\r\n\u2028Second paragraph.` : text,
            })
          );

        if (blocked)
          yield* graphs.command(
            { kind: "session", sessionId: WORKER },
            CommandId.make("block"),
            C.WorkerBlock.make({
              constellationId: CID,
              attemptId: draft().id,
              on: [],
              reason: "Waiting for the Lead",
            })
          );
        yield* sendToWorker(draft().id, note);
        const before = yield* snapshot;
        const receipts = [...before.peers.keys()].map((id) => inputDeliveryKey(id, WORKER));
        const [operatorId] = before.messages.keys();
        yield* delivery.start();
        yield* delivery.flush();
        expect(w.turns).toHaveLength(0);
        yield* finish(WORKER);
        const workerTurns = () => w.turns.filter((t) => t.sessionId === WORKER);
        yield* wait(() => Effect.succeed(workerTurns().length === 1));
        expect([...(workerTurns()[0]?.prompt.match(/Peer input \d+\./g) ?? [])]).toEqual(texts);
        expect(workerTurns()[0]?.prompt).not.toContain(note);
        expect(workerTurns()[0]?.prompt).toContain(
          'Polaris peer message from task "B"\n\n> Peer input 1.\n> \n> Second paragraph.'
        );
        const first = yield* snapshot;
        expect([...first.inputDeliveries.keys()]).toEqual(receipts);
        expect(first.messages.get(operatorId!)?.text).toBe(note);
        expect(first.graph.attempts.find((a) => a.id === draft().id)?.state).toBe("working");

        if (blocked) {
          const store = yield* EventStore;

          const events = yield* store.readConstellationEvents({
            constellationId: CID,
            after: 0,
            upTo: (yield* store.model).sequence,
          });

          expect(
            events.find((e) => Predicate.isTagged(e.event, "AttemptUnblocked"))?.event
          ).toMatchObject({ queuedInputId: operatorId });
        }

        yield* finish(WORKER);
        yield* wait(() => Effect.succeed(workerTurns().length === 2));
        expect(workerTurns()[1]?.prompt).toContain(note);
        expect((yield* snapshot).inputDeliveries.has(inputDeliveryKey(operatorId!, WORKER))).toBe(
          true
        );
      })
    );
  }
);

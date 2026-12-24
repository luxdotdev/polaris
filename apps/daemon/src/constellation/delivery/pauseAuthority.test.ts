import { expect, test } from "bun:test";
import {
  Actor,
  AnswerAction,
  Attempt,
  CommandId,
  ConstellationQuestion,
  HostId,
  MessageTarget,
  PersonId,
  SetConstellationStateAction,
  ShareId,
  type ConstellationCommand,
} from "@polaris/protocol";
import { Context, Effect, Queue, Struct } from "effect";
import { C, CID, draft } from "../../engine/constellation.testing.ts";
import { RequestShare } from "../../shares/connection.ts";
import { EventStore } from "../../store/EventStore.ts";
import { actingCaller } from "../rpc.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery, type DeliveryPacket } from "./index.ts";
import { awaitDelivery, setup, wait, WORKER, world } from "./testing.ts";

const attemptId = draft().id;

const actor = Actor.cases.Teammate.make({
  shareId: ShareId.make("shared-constellation"),
  personId: PersonId.make("contributor"),
  name: "Taylor",
});

const command = Effect.fnUntraced(function* (input: ConstellationCommand, shared = false) {
  const graphs = yield* Constellations;
  const caller = actingCaller(Context.empty());

  const binding = yield* shared
    ? caller.pipe(
        Effect.provideService(RequestShare, { actor, grant: ["turn"], role: "contributor" })
      )
    : caller;

  return yield* graphs.command(binding, CommandId.make(crypto.randomUUID()), input);
});

const states = SetConstellationStateAction.cases;

const set = (action: SetConstellationStateAction) =>
  command(C.SetState.make({ constellationId: CID, action }));

const message = (text: string) =>
  C.Message.make({
    constellationId: CID,
    text,
    target: MessageTarget.cases.Worker.make({ attemptId }),
  });

const answer = (text: string) =>
  C.Answer.make({
    constellationId: CID,
    action: AnswerAction.cases.Question.make({ attemptId, questionId: "q1", text }),
  });

const ask = Effect.gen(function* () {
  const graphs = yield* Constellations;
  yield* graphs.command(
    { kind: "session", sessionId: WORKER },
    CommandId.make("ask"),
    C.WorkerAsk.make({
      constellationId: CID,
      attemptId,
      question: new ConstellationQuestion({
        id: "q1",
        to: "user",
        text: "Which checkout?",
        blocking: true,
      }),
    })
  );
});

const workerTurns = Effect.flatMap(EventStore, (store) =>
  Effect.map(store.model, (model) => model.sessions.get(WORKER)!.turns)
);

test.each([false, true])(
  "a Teammate's worker input (Answer: %s) waits for Resume",
  async (answers) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* setup();

        if (answers) yield* ask;
        yield* set(states.Pause.make({}));
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        const text = "Use the review checkout";
        const queued = yield* command(answers ? answer(text) : message(text), true);
        yield* awaitDelivery(queued.sequence!);
        yield* delivery.flush();
        expect(yield* workerTurns).toEqual([]);
        const model = yield* (yield* EventStore).model;
        const inputs = [...model.constellations.get(CID)!.messages.values()];
        expect(inputs).toHaveLength(1);
        expect(inputs[0]).toMatchObject({ by: "user", actor, text });

        yield* set(states.Resume.make({}));
        yield* wait(() => workerTurns.pipe(Effect.map((turns) => turns.length > 0)));
        yield* delivery.flush();
        const turns = yield* workerTurns;
        expect(turns).toHaveLength(1);
        expect(turns[0]?.prompt).toContain('"Taylor" (a Teammate)');
        expect(turns[0]?.prompt).toContain(text);
      })
    );
  }
);

const remoteWorld = () => {
  const packets = Effect.runSync(Queue.unbounded<DeliveryPacket>());
  const scheduled: string[] = [];

  const w = world(":memory:", {
    attempt: Attempt.make(Struct.assign(draft(), { hostId: HostId.make("remote-worker") })),
    onInputJob: (job) =>
      Effect.sync(() => {
        if (job.phase === "registered") scheduled.push(job.inputId);
      }),
    remoteSend: (packet) => Queue.offer(packets, packet).pipe(Effect.asVoid),
  });

  return { w, packets, scheduled };
};

test("only the owner's input is sent to a remote worker during Pause", async () => {
  const { w, packets, scheduled } = remoteWorld();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* set(states.Pause.make({}));
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      const teammate = yield* command(message("Teammate input"), true);
      yield* awaitDelivery(teammate.sequence!);
      yield* delivery.flush();
      expect(scheduled).toEqual([]);

      yield* command(message("Owner input"));
      const owner = yield* Queue.take(packets);
      expect(owner.input.text).toContain("Owner input");
      expect(owner.byUser).toBe(true);

      yield* set(states.Resume.make({}));
      const resumed = yield* Queue.take(packets);
      expect(resumed.input.text).toContain("Teammate input");
      expect(resumed.byUser).toBeUndefined();
    })
  );
});

test("a running graph does not mark Teammate input owner-authorized in transit", async () => {
  const { w, packets } = remoteWorld();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* (yield* ConstellationDelivery).start();
      yield* command(message("Teammate input"), true);
      const packet = yield* Queue.take(packets);
      expect(packet.input.text).toContain("Teammate input");
      expect(packet.byUser).toBeUndefined();
    })
  );
});

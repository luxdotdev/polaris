import { join } from "node:path";
import { expect, test } from "bun:test";
import {
  AnswerAction,
  CommandId,
  ReviewAction,
  ConstellationQuestion,
  ConstellationSettings,
  MessageTarget,
  type Turn,
} from "@polaris/protocol";
import { Deferred, Effect, Predicate, Queue } from "effect";
import { TestClock } from "effect/testing";
import { A, C, CID, LEAD, draft, report } from "../../engine/constellation.testing.ts";
import { recoverSession } from "../../engine/recovery.constellation.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { inputDeliveryKey } from "../../store/constellation.ts";
import { readLogbook } from "../logbook/index.ts";
import { statusOutline } from "../status.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery, type DeliveryInputObservation } from "./index.ts";
import {
  awaitDelivery,
  fakeWorkerAdmission,
  finishObserved,
  send,
  setup,
  signal,
  WORKER,
  world,
} from "./testing.ts";

const lead = { kind: "session" as const, sessionId: LEAD };

const worker = { kind: "session" as const, sessionId: WORKER };

const attemptId = draft().id;

const target = MessageTarget.cases.Worker.make({ attemptId });

const message = (text: string) => C.Message.make({ constellationId: CID, target, text });

const ask = C.WorkerAsk.make({
  constellationId: CID,
  attemptId,
  question: new ConstellationQuestion({
    id: "base",
    to: "lead",
    text: "Which base should I use?",
    blocking: true,
  }),
});

const answer = C.Answer.make({
  constellationId: CID,
  action: AnswerAction.cases.Question.make({
    attemptId,
    questionId: "base",
    text: "Use the integration branch instead.",
  }),
});

test.each([false, true])(
  "ten messages sent during an fx Turn arrive together (admission: %s)",
  async (admitted) => {
    const jobs = Effect.runSync(Queue.unbounded<DeliveryInputObservation>());
    const started = Effect.runSync(Deferred.make<Turn>());

    const w = world(":memory:", {
      canSteer: false,
      onRun: (turn) =>
        turn.sessionId === WORKER
          ? Deferred.succeed(started, turn).pipe(Effect.asVoid)
          : Effect.void,
      onInputJob: (job) => Queue.offer(jobs, job).pipe(Effect.asVoid),
    });

    const texts = Array.from({ length: 10 }, (_, i) => `Correction ${i + 1}.`);

    await w.run(
      Effect.gen(function* () {
        yield* setup(undefined, "fx");

        if (admitted) yield* fakeWorkerAdmission(yield* EventStore, WORKER);
        yield* send(WORKER);
        const graphs = yield* Constellations;
        const delivery = yield* ConstellationDelivery;
        const store = yield* EventStore;
        const held = (yield* store.model).sessions.get(WORKER)!.turns.at(-1)!;
        yield* delivery.start();
        yield* awaitDelivery();
        const receipts: string[] = [];

        for (const [i, text] of texts.entries()) {
          const queued = yield* graphs.command(
            lead,
            CommandId.make(`correction-${i}`),
            message(text)
          );

          yield* awaitDelivery(queued.sequence);
          const graph = (yield* store.model).constellations.get(CID)!;
          const input = [...graph.messages.values()].find((item) => item.text === text)!;
          receipts.push(inputDeliveryKey(input.id, WORKER));
          expect(graph.inputDeliveries.size).toBe(0);

          if (admitted) {
            expect(yield* Queue.take(jobs)).toEqual({
              phase: "waiting",
              inputId: input.id,
              sessionId: WORKER,
              turnId: held.id,
            });
          }

          yield* TestClock.adjust(6000);
          yield* delivery.flush();
        }

        expect(w.turns).toEqual([]);
        expect(w.steers).toEqual([]);
        yield* finishObserved(WORKER);
        expect((yield* Deferred.await(started)).id).not.toBe(held.id);
        expect(
          w.turns
            .filter((t) => t.sessionId === WORKER)
            .map((t) => [...(t.prompt.match(/Correction \d+\./g) ?? [])])
        ).toEqual([texts]);
        const graph = (yield* store.model).constellations.get(CID)!;
        expect(graph.messages.size).toBe(0);
        expect([...graph.inputDeliveries.keys()]).toEqual(receipts);
        expect(w.steers).toEqual([]);
      })
    );
  }
);

test("the Lead's answer before an fx worker blocks resumes the worker in its next Turn", async () => {
  const w = world(":memory:", { canSteer: false });

  await w.run(
    Effect.gen(function* () {
      yield* setup(undefined, "fx");
      yield* send(WORKER);
      const graphs = yield* Constellations;
      const delivery = yield* ConstellationDelivery;
      const store = yield* EventStore;
      yield* delivery.start();
      yield* awaitDelivery();
      yield* graphs.command(worker, CommandId.make("ask-base"), ask);
      yield* graphs.command(lead, CommandId.make("answer-base"), answer);
      yield* delivery.flush();

      const blocked = yield* graphs.command(
        worker,
        CommandId.make("block-on-answer"),
        C.WorkerBlock.make({
          constellationId: CID,
          attemptId,
          on: [],
          reason: "Waiting for the Lead's answer",
        })
      );

      yield* awaitDelivery(blocked.sequence);
      const held = (yield* store.model).constellations.get(CID)!;
      const [reply] = held.messages.keys();
      expect(held.graph.attempts[0]?.state).toBe("blocked");
      expect(held.messages.size).toBe(1);
      expect(held.inputDeliveries.size).toBe(0);
      expect(w.turns.filter((t) => t.sessionId === WORKER)).toEqual([]);
      yield* finishObserved(WORKER);
      const [resumed] = w.turns.filter((t) => t.sessionId === WORKER);
      expect(resumed?.prompt).toContain("Use the integration branch instead.");
      const graph = (yield* store.model).constellations.get(CID)!;
      expect(graph.graph.attempts[0]?.state).toBe("working");
      expect(graph.messages.size).toBe(0);
      expect([...graph.inputDeliveries.keys()]).toEqual([inputDeliveryKey(reply!, WORKER)]);
    })
  );
});

test("the Lead's amendment is on the Logbook before delivery, and reaches the next Turn without a Claim", async () => {
  const w = world();
  const text = "Keep the v1 route, but only for existing accounts.";

  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* send(WORKER);
      const graphs = yield* Constellations;
      const store = yield* EventStore;
      const delivery = yield* ConstellationDelivery;
      const amend = C.Message.make({ constellationId: CID, target, text, amend: true });

      yield* delivery.start();

      const denied = yield* graphs
        .command(worker, CommandId.make("forged-amend"), amend)
        .pipe(Effect.flip);

      expect(denied.findings[0]?.code).toBe("E-AUTHORITY");
      yield* graphs.command(lead, CommandId.make("amend"), amend);
      yield* delivery.flush();

      const page = yield* readLogbook(store, worker, { constellationId: CID, taskId: A });
      expect(page.entries.find((e) => Predicate.isTagged(e, "Message"))).toMatchObject({
        author: "lead",
        channel: "operator",
        amend: true,
        attemptId,
        text,
      });
      expect(w.steers).toEqual([]);
      expect(w.turns).toEqual([]);

      yield* finishObserved(WORKER);
      expect(w.turns).toHaveLength(1);
      expect(w.prompts[0]).toContain("Attempt amendment from the Lead");
      expect(w.prompts[0]).toContain("No additional decision authority.");
      expect(w.prompts[0]).toContain(text);
      expect((yield* store.model).constellations.get(CID)!.graph.attempts[0]?.claim).toBeNull();
    })
  );
});

test("a queued operator message is flagged after Claim and expires durably at settlement", async () => {
  const w = world(":memory:", { canSteer: false });

  await w.run(
    Effect.gen(function* () {
      yield* setup(ConstellationSettings.make({ claimCoalescingMs: 0 }), "fx");
      yield* send(WORKER);
      const graphs = yield* Constellations;
      const store = yield* EventStore;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* awaitDelivery();

      const queued = yield* graphs.command(
        lead,
        CommandId.make("late-message"),
        message("Queued before review")
      );

      yield* awaitDelivery(queued.sequence);

      const claim = yield* graphs.command(
        worker,
        CommandId.make("claim"),
        C.WorkerClaim.make({
          constellationId: CID,
          attemptId,
          claim: report(),
        })
      );

      yield* awaitDelivery(claim.sequence);
      const claimed = (yield* store.model).constellations.get(CID)!;
      const [id] = claimed.messages.keys();

      if (id === undefined) throw new Error("No message was held through the Claim");
      expect(statusOutline(claimed)).toContain(
        "undelivered after claim (A); expires when the Attempt settles"
      );

      yield* finishObserved(WORKER);
      expect(w.turns.filter((t) => t.sessionId === WORKER)).toEqual([]);
      expect((yield* store.model).constellations.get(CID)!.inputDeliveries.size).toBe(0);
      expect(claimed.digests.map((digest) => digest.turnId)).toEqual(
        w.turns.filter((turn) => turn.sessionId === LEAD).map((turn) => turn.id)
      );
      expect(w.turns.find((t) => t.sessionId === LEAD)?.prompt).toContain(
        "1 message was not delivered before the Claim."
      );

      const amend = C.Message.make({
        constellationId: CID,
        target,
        text: "Do not reopen",
        amend: true,
      });

      const denied = yield* graphs
        .command(lead, CommandId.make("amend-review"), amend)
        .pipe(Effect.flip);

      expect(denied.findings[0]?.code).toBe("E-AMEND-STATE");

      const accepted = yield* graphs.command(
        { kind: "user" },
        CommandId.make("accept-claim"),
        C.Review.make({
          constellationId: CID,
          attemptId,
          revision: claimed.graph.attempts[0]!.revision,
          action: ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] }),
        })
      );

      if (claim.sequence === null || accepted.sequence === null)
        throw new Error("Expected committed Claim and acceptance");

      const settlement = yield* store.readConstellationEvents({
        constellationId: CID,
        after: claim.sequence,
        upTo: accepted.sequence,
      });

      const resolutions = settlement
        .map(({ event }) => event)
        .filter((event) => Predicate.isTagged(event, "OperatorMessageResolved"));

      expect(resolutions.map((event) => event.id)).toEqual([id]);
      expect(resolutions[0]?.reason).toContain("expired before delivery");
      yield* delivery.acknowledge(id, WORKER);
      const settled = (yield* store.model).constellations.get(CID)!;
      expect(settled.graph.attempts[0]?.state).toBe("accepted");
      expect(statusOutline(settled)).not.toContain("Queued before review");
      expect(settled.inputDeliveries.size).toBe(0);
      const page = yield* readLogbook(store, lead, { constellationId: CID, taskId: A });
      expect(
        page.entries.some(
          (e) => Predicate.isTagged(e, "Note") && e.text.includes("expired before delivery")
        )
      ).toBe(true);
    })
  );
});

test("an open worker question returns in the Lead's next digest after a Daemon restart", async () => {
  const dir = newTempDir("polaris-lead-question-restart-");
  const path = join(dir, "events.sqlite");
  const before = world(path, { cutBeforeRun: (turn) => turn.sessionId === LEAD });

  try {
    await before.run(
      Effect.gen(function* () {
        yield* setup();
        const graphs = yield* Constellations;
        const store = yield* EventStore;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* awaitDelivery();
        const asked = yield* graphs.command(worker, CommandId.make("durable-question"), ask);
        yield* awaitDelivery(asked.sequence);
        const snapshot = (yield* store.model).constellations.get(CID)!;
        expect(snapshot.graph.pendingNotifications).toEqual([]);
        expect(snapshot.graph.openQuestions.map((q) => q.question.id)).toEqual(["base"]);
        expect(snapshot.digests).toHaveLength(1);
        expect(before.turns).toEqual([]);
        const cut = (yield* store.model).sessions.get(LEAD)!.turns.at(-1)!;
        yield* recoverSession(
          { store },
          LEAD,
          "restart",
          new Date(Date.parse(cut.startedAt) + 1).toISOString()
        );
      })
    );

    const after = world(path);
    await after.run(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const graphs = yield* Constellations;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* awaitDelivery();
        const reopened = yield* store.model;
        const cut = reopened.sessions.get(LEAD)!.turns.at(-1)!;
        expect(cut.status).toBe("interrupted");
        expect(after.turns).toEqual([]);
        const notifications = reopened.constellations.get(CID)!.graph.pendingNotifications;
        expect(
          notifications.map((n) =>
            Predicate.isTagged(n.item, "Question") ? n.item.question.id : null
          )
        ).toEqual(["base"]);

        // The continued Turn is the old one; the question should arrive in a new digest.
        yield* signal(LEAD, { type: "turn.continue" });
        yield* finishObserved(
          LEAD,
          "completed",
          new Date(Date.parse(cut.endedAt!) + 1).toISOString()
        );
        const received = after.turns.filter((t) => t.sessionId === LEAD);
        expect(received).toHaveLength(1);
        expect(received[0]?.id).not.toBe(cut.id);
        expect((yield* store.model).constellations.get(CID)!.digests.at(-1)?.turnId).toBe(
          received[0]?.id
        );
        expect(received[0]?.prompt).toContain(
          "A asks lead (questionId base, blocking): Which base should I use?"
        );
        expect(
          (yield* store.model).constellations
            .get(CID)!
            .graph.openQuestions.map((q) => q.question.id)
        ).toEqual(["base"]);
        const page = yield* readLogbook(store, lead, { constellationId: CID, taskId: A });
        expect(page.entries.filter((e) => Predicate.isTagged(e, "Question"))).toHaveLength(1);
        yield* graphs.command(lead, CommandId.make("answer-after-restart"), answer);
        expect((yield* store.model).constellations.get(CID)!.graph.openQuestions).toEqual([]);
      })
    );
  } finally {
    removeTempDir(dir);
  }
});

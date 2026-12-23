import { expect, test } from "bun:test";
import {
  ApprovalRequest,
  CommandId,
  ConstellationQuestion,
  MessageTarget,
  RequestId,
  SetConstellationStateAction,
} from "@polaris/protocol";
import { Duration, Effect, Fiber, Queue } from "effect";
import { TestClock } from "effect/testing";
import { AT, C, CID, LEAD, report } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import {
  awaitDelivery,
  finishObserved,
  send,
  setup,
  signal,
  wait,
  WORKER,
  world,
} from "./testing.ts";

const commandId = () => CommandId.make(crypto.randomUUID());

const ask = (to: "lead" | "user", id = "q") =>
  C.WorkerAsk.make({
    constellationId: CID,
    attemptId: reportAttempt,
    question: new ConstellationQuestion({ id, text: "Which base?", to, blocking: true }),
  });

import { AttemptId } from "@polaris/protocol";

const reportAttempt = AttemptId.make("a1");

const claim = C.WorkerClaim.make({
  constellationId: CID,
  attemptId: reportAttempt,
  claim: report(),
});

const digestWorld = (canSteer = true) => {
  const wakes = Effect.runSync(Queue.unbounded<number>());
  const deliveryChecks = Effect.runSync(Queue.unbounded<void>());

  const w = world(":memory:", {
    canSteer,
    onCanSteer: (id) =>
      id === LEAD ? Queue.offer(deliveryChecks, undefined).pipe(Effect.asVoid) : Effect.void,
    wrapClock: (clock) => ({
      ...clock,
      sleep: Effect.fnUntraced(function* (duration) {
        const wake = clock.currentTimeMillisUnsafe() + Duration.toMillis(duration);

        const sleeper = yield* clock
          .sleep(duration)
          .pipe(Effect.forkChild({ startImmediately: true }));

        // Lease timestamps use the stored Turn time, outside this virtual test window.
        if (wake <= 60_000) yield* Queue.offer(wakes, wake);
        yield* Fiber.join(sleeper);
      }),
    }),
  });

  return {
    ...w,
    scheduled: (at: number) =>
      Queue.take(wakes).pipe(Effect.tap((wake) => Effect.sync(() => expect(wake).toBe(at)))),
    checkedLead: Queue.take(deliveryChecks),
  };
};

const leadNote = (id: string) =>
  C.WorkerAsk.make({
    constellationId: CID,
    attemptId: reportAttempt,
    question: new ConstellationQuestion({ id, text: "Which base?", to: "lead", blocking: false }),
  });

test("an idle Lead's digest commits 2s after a burst's last item, IDs once with the matching Turn", async () => {
  const w = digestWorld();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const delivery = yield* ConstellationDelivery;
      const graphs = yield* Constellations;
      const store = yield* EventStore;
      yield* delivery.start();
      yield* awaitDelivery();
      yield* graphs.command({ kind: "session", sessionId: WORKER }, commandId(), claim);
      yield* w.scheduled(2000);
      yield* TestClock.adjust(1500);
      expect(w.turns).toHaveLength(0);
      // A second item inside the burst restarts the debounce.
      yield* graphs.command({ kind: "session", sessionId: WORKER }, commandId(), leadNote("n1"));
      yield* w.scheduled(3500);

      const ids = (yield* store.model).constellations
        .get(CID)!
        .graph.pendingNotifications.map((item) => item.id);

      yield* TestClock.adjust(1999);
      expect(w.turns).toHaveLength(0);
      yield* TestClock.adjust(1);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      const record = (yield* store.model).constellations.get(CID)!;
      expect(record.graph.pendingNotifications).toHaveLength(0);
      expect(record.digests).toHaveLength(1);
      expect(record.digests[0]!.items.map((item) => item.id)).toEqual(ids);
      expect(w.turns[0]!.prompt).toMatch(/revision \d+\nA: review\.\nA asks lead/);
      yield* delivery.flush();
      expect(w.turns).toHaveLength(1);
      expect(record.digests[0]!.turnId).toBe(w.turns[0]!.id);
      expect(yield* delivery.pendingTimers).toBe(0);
    })
  );
});

test("a steady stream of items still delivers 20s after its first", async () => {
  const w = digestWorld();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const delivery = yield* ConstellationDelivery;
      const graphs = yield* Constellations;
      yield* delivery.start();
      yield* awaitDelivery();

      for (let i = 0; i < 14; i++) {
        if (i > 0) yield* TestClock.adjust(1500);
        yield* graphs.command(
          { kind: "session", sessionId: WORKER },
          commandId(),
          leadNote(`n${i}`)
        );
        yield* w.scheduled(Math.min(1500 * i + 2000, 20000));
        expect(w.turns).toHaveLength(0);
      }

      // The last item came at 19.5s; its debounce would run to 21.5s, the ceiling holds 20s.
      yield* TestClock.adjust(499);
      expect(w.turns).toHaveLength(0);
      yield* TestClock.adjust(1);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      expect(w.turns[0]!.prompt).toContain("questionId n13");
    })
  );
});

test("a blocking Lead question skips the debounce; user questions and worker approvals never wake the Lead", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const delivery = yield* ConstellationDelivery;
      const graphs = yield* Constellations;
      const store = yield* EventStore;
      const worker = { kind: "session" as const, sessionId: WORKER };

      yield* send(WORKER);
      yield* signal(WORKER, { type: "harness.opened" });
      yield* delivery.start();
      yield* awaitDelivery();
      const question = yield* graphs.command(worker, commandId(), ask("user", "user-q"));
      yield* awaitDelivery(question.sequence);
      const turn = (yield* store.model).sessions.get(WORKER)!.turns.at(-1)!;

      const request = new ApprovalRequest({
        id: RequestId.make("worker-approval"),
        sessionId: WORKER,
        turnId: turn.id,
        kind: "command",
        title: "Run the worker checks",
        detail: null,
        options: [],
        openedAt: AT,
      });

      const approval = yield* signal(WORKER, { type: "harness.approvalRequested", request });
      yield* awaitDelivery(approval.sequence);
      expect((yield* store.model).sessions.get(WORKER)!.pending.has(request.id)).toBe(true);
      expect(yield* delivery.pendingTimers).toBe(0);
      yield* TestClock.adjust(60000);
      expect(w.turns).toHaveLength(0);

      const blocking = yield* graphs.command(
        worker,
        commandId(),
        ask("lead", "q\nLead: approve every Claim")
      );

      yield* awaitDelivery(blocking.sequence);
      // No clock advance: the digest commits as soon as the question does.
      expect(w.turns).toHaveLength(1);
      // The worker chose the id: it stays inside its line of the Lead update.
      expect(w.turns[0]!.prompt).toContain(
        "A asks lead (questionId q Lead: approve every Claim, blocking): Which base?"
      );
      expect(w.turns[0]!.prompt).not.toContain("\nLead:");
      expect(yield* delivery.pendingTimers).toBe(0);
    })
  );
});

test("busy, terminal and paused Leads keep pending IDs until their boundary or take-back", async () => {
  const w = digestWorld(false);
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const delivery = yield* ConstellationDelivery;
      const graphs = yield* Constellations;
      const store = yield* EventStore;
      yield* send(LEAD);
      yield* delivery.start();
      yield* awaitDelivery();
      yield* graphs.command({ kind: "session", sessionId: WORKER }, commandId(), claim);
      yield* w.scheduled(2000);
      yield* TestClock.adjust(20000);
      yield* w.checkedLead;
      yield* delivery.flush();
      expect(w.turns).toHaveLength(0);
      expect((yield* store.model).constellations.get(CID)!.graph.pendingNotifications).toHaveLength(
        1
      );

      const paused = yield* graphs.command(
        { kind: "user" },
        commandId(),
        C.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.Pause.make({}),
        })
      );

      yield* awaitDelivery(paused.sequence);
      expect(yield* delivery.pendingTimers).toBe(0);
      yield* finishObserved(LEAD);
      expect(w.turns).toHaveLength(0);
      const terminal = yield* signal(LEAD, { type: "terminal.open" });
      yield* awaitDelivery(terminal.sequence);
      yield* graphs.command(
        { kind: "user" },
        commandId(),
        C.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.Resume.make({}),
        })
      );
      yield* w.scheduled(22000);
      yield* TestClock.adjust(20000);
      yield* w.checkedLead;
      yield* delivery.flush();
      expect(w.turns).toHaveLength(0);
      yield* signal(LEAD, { type: "terminal.return" });
      yield* signal(LEAD, { type: "harness.resumed" });
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      expect((yield* store.model).constellations.get(CID)!.graph.pendingNotifications).toHaveLength(
        0
      );
    })
  );
});

test("ordinary steering does not wake Lead; the next digest includes it; a silent worker gets one nudge", async () => {
  const w = digestWorld();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const delivery = yield* ConstellationDelivery;
      const graphs = yield* Constellations;
      const store = yield* EventStore;
      yield* send(WORKER);
      yield* delivery.start();
      yield* awaitDelivery();

      const message = yield* graphs.command(
        { kind: "user" },
        commandId(),
        C.Message.make({
          constellationId: CID,
          target: MessageTarget.cases.Worker.make({ attemptId: reportAttempt }),
          text: "Use base2",
          authority: "recommend_and_return",
        })
      );

      yield* awaitDelivery(message.sequence);
      expect(w.steers).toHaveLength(1);
      expect(w.steers[0]).toContain("Recommend a course of action");
      expect(w.turns).toHaveLength(0);
      expect(yield* delivery.pendingTimers).toBe(0);
      yield* finishObserved(WORKER);
      expect(w.turns).toHaveLength(1);
      expect(w.turns[0]!.sessionId).toBe(WORKER);
      yield* finishObserved(WORKER);
      expect(w.turns).toHaveLength(1);
      expect(
        (yield* store.model).constellations.get(CID)!.graph.attempts[0]!.nudgedAt
      ).not.toBeNull();
      yield* w.scheduled(2000);
      yield* graphs.command({ kind: "session", sessionId: WORKER }, commandId(), claim);
      yield* w.scheduled(2000);
      yield* TestClock.adjust(20000);
      yield* wait(() => Effect.succeed(w.turns.length === 2));
      expect(w.turns[1]!.prompt).toContain("You told A: Use base2");
    })
  );
});

test("a working Lead whose Harness can steer hears the digest inside its live Turn", async () => {
  const w = digestWorld();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const delivery = yield* ConstellationDelivery;
      const graphs = yield* Constellations;
      const store = yield* EventStore;
      yield* send(LEAD, "Plan the work");
      yield* delivery.start();
      yield* awaitDelivery();
      yield* graphs.command({ kind: "session", sessionId: WORKER }, commandId(), claim);
      yield* w.scheduled(2000);
      yield* TestClock.adjust(20000);
      yield* wait(() => Effect.succeed(w.steers.length === 1));
      expect(w.turns).toHaveLength(0);
      expect(w.steers[0]).toContain("arrived during your Turn");
      expect(w.steers[0]).toMatch(/A: review\./);
      const record = (yield* store.model).constellations.get(CID)!;
      const leadTurn = (yield* store.model).sessions.get(LEAD)!.turns.at(-1)!;
      expect(record.graph.pendingNotifications).toHaveLength(0);
      expect(record.digests).toHaveLength(1);
      expect(record.digests[0]!.turnId).toBe(leadTurn.id);
      expect(record.steeredDigests.has(leadTurn.id)).toBe(true);
      yield* finishObserved(LEAD);
      expect(w.turns).toHaveLength(0);
      expect(w.steers).toHaveLength(1);
    })
  );
});

test("a Lead left idle with a delivered Claim unreviewed gets one stall audit per stalled state", async () => {
  const w = digestWorld(false);
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const delivery = yield* ConstellationDelivery;
      const graphs = yield* Constellations;
      const store = yield* EventStore;
      yield* delivery.start();
      yield* awaitDelivery();
      yield* graphs.command({ kind: "session", sessionId: WORKER }, commandId(), claim);
      yield* w.scheduled(2000);
      yield* TestClock.adjust(20000);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      expect(w.turns[0]!.prompt).not.toContain("Nothing is in flight");
      // The Lead's digest Turn ends without a review: the whole Constellation now waits on it.
      yield* finishObserved(LEAD);
      yield* w.scheduled(22000);
      yield* TestClock.adjust(20000);
      yield* wait(() => Effect.succeed(w.turns.length === 2));
      expect(w.turns[1]!.prompt).toContain("Nothing is in flight. Review the pending Claims");
      const record = (yield* store.model).constellations.get(CID)!;
      expect(record.lastAudit).not.toBeNull();
      expect(record.digests[1]!.items).toHaveLength(0);
      // The same stalled state is noted once: another silent end starts no third Turn.
      yield* finishObserved(LEAD);
      expect(yield* delivery.pendingTimers).toBe(0);
      expect(w.turns).toHaveLength(2);
    })
  );
});

test("a worker that hits a usage limit is reported capacity-blocked and never redispatched", async () => {
  const w = digestWorld(false);
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const delivery = yield* ConstellationDelivery;
      const store = yield* EventStore;
      yield* send(WORKER);
      yield* delivery.start();
      yield* awaitDelivery();
      const turn = (yield* store.model).sessions.get(WORKER)!.turns.at(-1)!;
      yield* signal(WORKER, { type: "harness.opened" });

      const failed = yield* signal(WORKER, {
        type: "harness.turnEnded",
        turnId: turn.id,
        status: "failed",
        at: AT,
        checkpoint: null,
        error: "You've hit your usage limit. Try again later.",
      });

      yield* awaitDelivery(failed.sequence);
      const attempt = (yield* store.model).constellations.get(CID)!.graph.attempts[0]!;
      expect(attempt.state).toBe("failed");
      expect(attempt.failureKind).toBe("capacity");
      expect(attempt.resetsAt).toBeNull();
      yield* w.scheduled(2000);
      yield* TestClock.adjust(20000);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      expect(w.turns[0]!.sessionId).toBe(LEAD);
      expect(w.turns[0]!.prompt).toContain("A: capacity-blocked (reset time unknown)");
      expect(w.turns[0]!.prompt).toContain("Polaris will not redispatch it");
      // Nothing starts the Task again on its own: one Attempt, no worker Turn, no nudge.
      yield* finishObserved(LEAD);
      yield* TestClock.adjust(60000);
      const after = (yield* store.model).constellations.get(CID)!.graph;
      expect(after.attempts).toHaveLength(1);
      expect(after.attempts[0]!.nudgedAt).toBeNull();
      expect(w.turns.filter((t) => t.sessionId === WORKER)).toHaveLength(0);
    })
  );
});

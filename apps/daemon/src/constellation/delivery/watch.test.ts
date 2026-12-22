import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AttemptId,
  ConstellationQuestion,
  DomainEvent,
  MessageTarget,
  PlanOperation,
  SessionId,
  SetConstellationStateAction,
  TurnTrigger,
  WorkerPlacement,
  watchTriggered,
} from "@polaris/protocol";
import { Clock, Effect, Exit, Fiber, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { A, AT, C, CID, task } from "../../engine/constellation.testing.ts";
import { recoverSession } from "../../engine/recovery.constellation.ts";
import { notifier } from "../../mcp/sessions/notify.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import {
  awaitDelivery,
  finish,
  finishObserved,
  send,
  signal,
  wait,
  world,
  WORKER,
} from "./testing.ts";
import { NAVIGATOR_DIGEST_CEILING_MS, watchWindow } from "./watch.ts";
import {
  clock,
  commandId,
  LEAD,
  leadEnds,
  leadEndsObserved,
  leadSays,
  leadTurn,
  NAV,
  navigated,
  observeWatch,
  record,
  user,
  watchCeilingWorld,
  watchReceipts,
} from "./watch.testing.ts";

const watchTurns = (w: ReturnType<typeof world>) =>
  w.turns.filter((t) => t.sessionId === NAV && watchTriggered(t.trigger));

const leadTurns = (w: ReturnType<typeof world>) => w.turns.filter((t) => t.sessionId === LEAD);

/** The first watch, delivered and ended, so a test starts from a Navigator that has caught up. */
const caughtUp = Effect.fnUntraced(function* (w: ReturnType<typeof world>) {
  yield* navigated;
  const delivery = yield* ConstellationDelivery;
  yield* delivery.start();
  yield* awaitDelivery();
  yield* leadEndsObserved("Planned.");
  yield* TestClock.adjust(NAVIGATOR_DIGEST_CEILING_MS);
  yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
  yield* observeWatch(watchTurns(w)[0]!.id);
  yield* finishObserved(NAV, "completed", yield* clock);

  return delivery;
});

test("routine Lead Turns stay queued until the ceiling measured from the first Turn", async () => {
  const w = watchCeilingWorld();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* awaitDelivery();
      const attached = (yield* record).watch!.revision;
      expect(yield* delivery.pendingTimers).toBe(0);
      const deadline = (yield* Clock.currentTimeMillis) + NAVIGATOR_DIGEST_CEILING_MS;
      const first = yield* leadEndsObserved("I planned three Tasks.");
      const { at, timer } = yield* w.scheduled;
      expect(at).toBe(deadline);
      expect(yield* delivery.pendingTimers).toBe(1);
      yield* TestClock.adjust(60_000);
      expect(watchTurns(w)).toHaveLength(0);
      yield* send(LEAD, "Continue");
      const second = yield* leadEndsObserved("The database decision is still open.");
      expect(watchWindow(yield* record)).toBe(deadline);

      const status = yield* (yield* Constellations).status(
        { kind: "session", sessionId: NAV },
        CID,
        false
      );

      expect(status.summary).toContain("Navigator digest: 2 Lead Turns waiting.");
      yield* TestClock.setTime(deadline - 1);
      expect(watchTurns(w)).toHaveLength(0);
      yield* TestClock.adjust(1);
      expect(Exit.isSuccess(yield* Fiber.await(timer))).toBe(true);
      expect(watchTurns(w)).toHaveLength(1);
      const turn = watchTurns(w)[0]!;

      expect(turn.trigger).toEqual(
        TurnTrigger.cases.WatchTurn.make({
          constellationId: CID,
          leadTurnIds: [first, second],
          sinceRevision: attached,
        })
      );
      expect(turn.prompt).toContain("the Lead ended 2 Turns");
      expect(turn.prompt).toContain(
        "The Lead's last message:\n> The database decision is still open."
      );
      expect(turn.prompt).toContain(`changes since revision ${attached}`);
      expect(turn.prompt).not.toContain("I planned three Tasks.");

      const watched = (yield* (yield* EventStore).readConstellationEvents({
        constellationId: CID,
        after: 0,
        upTo: Number.MAX_SAFE_INTEGER,
      })).flatMap((e) => (Predicate.isTagged(e.event, "NavigatorWatched") ? [e.event] : []));

      expect(watched).toHaveLength(1);
      expect(watched[0]).toMatchObject({
        navigatorSessionId: NAV,
        turnId: turn.id,
        leadTurnIds: [first, second],
        steered: false,
      });
      yield* observeWatch(turn.id);
      expect(watchWindow(yield* record)).toBeNull();
      yield* TestClock.adjust(60_000);
      yield* delivery.flush();
      expect(watchTurns(w)).toHaveLength(1);
      expect(yield* delivery.pendingTimers).toBe(0);
    })
  );
});

test("a working Navigator hears the Lead's Turn inside its own, recorded as steered", async () => {
  const w = watchCeilingWorld();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* send(NAV, "What is the Lead doing?");
      yield* signal(NAV, { type: "harness.opened" });
      const working = (yield* (yield* EventStore).model).sessions.get(NAV)!.turns.at(-1)!;
      const deadline = (yield* Clock.currentTimeMillis) + NAVIGATOR_DIGEST_CEILING_MS;
      const ended = yield* leadEndsObserved("Dispatched A.");
      const { at, timer } = yield* w.scheduled;
      expect(at).toBe(deadline);
      yield* TestClock.setTime(deadline);
      expect(Exit.isSuccess(yield* Fiber.await(timer))).toBe(true);
      expect(w.steers).toHaveLength(1);
      expect(w.steers[0]).toContain("This update arrived during your Turn.");
      expect(w.steers[0]).toContain("The Lead's last message:\n> Dispatched A.");
      expect(watchTurns(w)).toHaveLength(0);
      expect((yield* record).watch!.watched).toEqual(new Set([ended]));

      const receipts = (yield* watchReceipts).map(({ event }) => event);
      expect(receipts).toMatchObject([
        { turnId: working.id, steered: true, phase: "prepared", leadTurnIds: [ended] },
        { turnId: working.id, steered: true, leadTurnIds: [ended] },
      ]);
      expect(receipts[1]?.preparedRevision).toBe(receipts[0]!.revision);
      expect(receipts[1]?.phase).toBeUndefined();
    })
  );
});

const away = {
  Dormant: signal(NAV, { type: "daemon.recover", cause: "restart", at: AT }),
  "in Needs You": Effect.gen(function* () {
    yield* send(NAV, "Hold on");
    yield* signal(NAV, { type: "daemon.recover", cause: "restart", at: AT });
  }),
};

for (const [state, leave] of Object.entries(away))
  test(`a Navigator that is ${state} is not woken; it catches up with one Watch Turn when it returns`, async () => {
    const w = watchCeilingWorld(":memory:", false);
    await w.run(
      Effect.gen(function* () {
        yield* navigated;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* awaitDelivery();
        yield* leave;
        const store = yield* EventStore;
        expect((yield* store.model).sessions.get(NAV)?.session.state).toBe(
          state === "Dormant" ? "dormant" : "needs-you"
        );
        const deadline = (yield* Clock.currentTimeMillis) + NAVIGATOR_DIGEST_CEILING_MS;
        const first = yield* leadEndsObserved("Planned.");
        const { at, timer } = yield* w.scheduled;
        expect(at).toBe(deadline);
        yield* TestClock.adjust(30_000);
        yield* send(LEAD, "Continue");
        const second = yield* leadEndsObserved("Dispatched.");
        yield* TestClock.setTime(deadline);
        expect(Exit.isSuccess(yield* Fiber.await(timer))).toBe(true);
        expect(w.turns.filter((t) => t.sessionId === NAV)).toHaveLength(0);
        expect([...(yield* record).watch!.pending.keys()]).toEqual([first, second]);

        // The user comes back: their Turn runs first, then the one coalesced wake.
        const back = yield* send(NAV, "Back");

        const started = Predicate.isTagged(back, "Committed")
          ? back.envelopes.find(({ event }) => DomainEvent.guards.SessionStateChanged(event))
          : undefined;

        if (started === undefined) throw new Error("No Session State change for the return Turn");
        yield* awaitDelivery(started.sequence);
        expect(watchTurns(w)).toHaveLength(0);
        yield* finishObserved(NAV, "completed", yield* clock);
        expect(watchTurns(w)).toHaveLength(1);
        const watch = watchTurns(w)[0]!;
        expect(watch.trigger).toMatchObject({ leadTurnIds: [first, second] });

        // A later return with nothing pending wakes no one.
        yield* observeWatch(watch.id);
        yield* finishObserved(NAV, "completed", yield* clock);
        yield* send(NAV, "Thanks");
        yield* finishObserved(NAV, "completed", yield* clock);
        expect(watchWindow(yield* record)).toBeNull();
        yield* TestClock.adjust(60_000);
        yield* delivery.flush();
        expect(watchTurns(w)).toHaveLength(1);
        expect(yield* delivery.pendingTimers).toBe(0);
      })
    );
  });

test("completion releases authority and delivers exactly one final Watch Turn", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      const final = yield* leadEnds("Nothing left to do.");
      yield* delivery.flush();

      yield* complete;
      expect((yield* record).graph.navigatorSessionId).toBeNull();
      yield* delivery.flush();
      expect(watchTurns(w).map((t) => t.trigger)).toMatchObject([{ leadTurnIds: [final] }]);
      expect(watchTurns(w)[0]!.prompt).toContain("Call notify exactly once with that outcome");
      yield* finish(NAV, "completed", yield* clock);
      yield* leadTurn("One more thing.");
      yield* delivery.flush();
      yield* TestClock.adjust(60000);
      expect(watchTurns(w)).toHaveLength(1);
      expect(yield* delivery.pendingTimers).toBe(0);
    })
  );
});

test("a restart re-derives the window from the log and delivers the Lead Turn that ended before it", async () => {
  const dir = newTempDir("watch-restart-");
  const file = join(dir, "state.sqlite");

  try {
    const before = watchCeilingWorld(file);

    const { deadline, ended, restartAt } = await before.run(
      Effect.gen(function* () {
        yield* navigated;
        yield* (yield* ConstellationDelivery).start();
        yield* awaitDelivery();
        const deadline = (yield* Clock.currentTimeMillis) + NAVIGATOR_DIGEST_CEILING_MS;
        const ended = yield* leadEndsObserved("Planned before the restart.");
        expect((yield* before.scheduled).at).toBe(deadline);
        yield* TestClock.adjust(25 * 60_000);
        expect(watchTurns(before)).toHaveLength(0);
        expect((yield* record).watch!.watched.size).toBe(0);

        return { deadline, ended, restartAt: yield* Clock.currentTimeMillis };
      })
    );

    const restarted = watchCeilingWorld(file);
    await restarted.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(restartAt);
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* awaitDelivery();
        const { at, timer } = yield* restarted.scheduled;
        expect(at).toBe(deadline);
        const status = yield* (yield* Constellations).status(user, CID, false);
        expect(status.summary).toContain("Navigator digest: 1 Lead Turn waiting.");
        yield* TestClock.setTime(deadline - 1);
        expect(watchTurns(restarted)).toHaveLength(0);
        yield* TestClock.adjust(1);
        expect(Exit.isSuccess(yield* Fiber.await(timer))).toBe(true);
        expect(watchTurns(restarted)).toHaveLength(1);
        expect(watchTurns(restarted)[0]!.trigger).toMatchObject({ leadTurnIds: [ended] });
        expect(watchTurns(restarted)[0]!.prompt).toContain("Planned before the restart.");
      })
    );
  } finally {
    removeTempDir(dir);
  }
});

const complete = Effect.gen(function* () {
  const graphs = yield* Constellations;

  for (const action of [
    SetConstellationStateAction.cases.Resume.make({}),
    SetConstellationStateAction.cases.Complete.make({}),
  ])
    yield* graphs.command(user, commandId(), C.SetState.make({ constellationId: CID, action }));
});

const tellNavigator = (text: string) =>
  Effect.gen(function* () {
    yield* (yield* Constellations).command(
      { kind: "session", sessionId: LEAD },
      commandId(),
      C.Message.make({ constellationId: CID, target: MessageTarget.cases.Navigator.make({}), text })
    );
  });

test("a later message cannot debounce a wake already due while the Navigator is busy", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* send(NAV, "Hold for this Turn");
      yield* tellNavigator("First message");
      yield* delivery.flush();
      yield* TestClock.adjust(2001);
      yield* delivery.flush();
      expect(watchTurns(w)).toHaveLength(0);

      yield* tellNavigator("Second message");
      yield* delivery.flush();
      yield* finish(NAV, "completed", yield* clock);
      yield* delivery.flush();
      expect(watchTurns(w)).toHaveLength(1);
      expect(watchTurns(w)[0]?.prompt).toContain("> First message\n> Second message");
    })
  );
});

test("a steerable Navigator gets a standalone final Watch Turn at its next boundary", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* send(NAV, "Hold for this Turn");
      yield* signal(NAV, { type: "harness.opened" });
      const ended = yield* leadEnds("Final Lead message.");
      yield* complete;
      yield* delivery.flush();
      expect(watchTurns(w)).toHaveLength(0);

      yield* finish(NAV, "completed", yield* clock);
      yield* delivery.flush();
      expect(watchTurns(w).map((t) => t.trigger)).toMatchObject([{ leadTurnIds: [ended] }]);
      expect(watchTurns(w)[0]!.prompt).toContain("Final Lead message.");
      expect(w.steers).toEqual([]);
    })
  );
});

test("a continued Lead Turn stays out of the digest until it ends again", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* finish(LEAD, "interrupted", yield* clock);
      yield* signal(LEAD, { type: "turn.continue" });
      yield* tellNavigator("I am following up.");
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
      expect(watchTurns(w)[0]!.trigger).toMatchObject({ leadTurnIds: [] });
      yield* finish(NAV, "completed", yield* clock);

      const ended = yield* leadEnds("Continued Turn result.");
      yield* delivery.flush();
      yield* TestClock.adjust(30 * 60_000);
      yield* wait(() => Effect.succeed(watchTurns(w).length === 2));
      expect(watchTurns(w)[1]!.trigger).toMatchObject({ leadTurnIds: [ended] });
    })
  );
});

test("a final wake with no routine Turns survives restarting before delivery", async () => {
  const dir = newTempDir("final-watch-restart-");
  const file = join(dir, "state.sqlite");

  try {
    let restartAt = 0;
    await world(file).run(
      Effect.gen(function* () {
        yield* navigated;
        yield* complete;
        expect((yield* record).graph.navigatorSessionId).toBeNull();
        restartAt = yield* Clock.currentTimeMillis;
      })
    );

    const restarted = world(file);
    await restarted.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(restartAt);
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* awaitDelivery();
        expect(watchTurns(restarted).map((t) => t.trigger)).toMatchObject([
          { final: true, leadTurnIds: [] },
        ]);
        const watch = watchTurns(restarted)[0]!;
        expect(watch.prompt).toContain("the Constellation ended");
        yield* observeWatch(watch.id);
        yield* finishObserved(NAV, "completed", yield* clock);
        expect((yield* record).watch).toBeNull();
        expect((yield* watchReceipts).map(({ event }) => event.turnId)).toEqual([watch.id]);
        expect(watchTurns(restarted)).toHaveLength(1);
      })
    );
  } finally {
    removeTempDir(dir);
  }
});

test.each([false, true])(
  "the same final Watch Turn resumes after reopening SQLite (already notified: %s)",
  async (alreadyNotified) => {
    const dir = newTempDir("final-watch-interrupted-");
    const file = join(dir, "state.sqlite");
    const input = { title: "Build complete", body: "The work is done." };

    try {
      const before = world(file);

      const original = await before.run(
        Effect.gen(function* () {
          yield* navigated;
          yield* (yield* ConstellationDelivery).start();
          yield* leadEnds("The work is done.");
          yield* complete;
          yield* (yield* ConstellationDelivery).flush();
          const final = watchTurns(before)[0]!;

          if (alreadyNotified) yield* notifier(yield* EventStore).notify(NAV, input, commandId());

          return final.id;
        })
      );

      const after = world(file);
      await after.run(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.now());
          const store = yield* EventStore;
          yield* recoverSession({ store }, NAV, "restart", yield* clock);
          const delivery = yield* ConstellationDelivery;
          yield* delivery.start();
          yield* delivery.flush();
          expect(watchTurns(after).map((turn) => turn.id)).toEqual([original]);
          expect(after.prompts.at(-1)).toContain("Call notify exactly once");

          const notices = notifier(store);
          const requestId = commandId();
          yield* notices.notify(NAV, input, requestId);
          yield* notices.notify(NAV, input, commandId());
          yield* finish(NAV, "completed", yield* clock);
          yield* notifier(store).notify(NAV, input, requestId);
          yield* delivery.flush();
          const { sequence } = yield* store.model;

          const events = yield* store.readEvents({
            after: 0,
            upTo: sequence,
            sessionId: NAV,
            eventTypes: ["SessionNotified"],
          });

          expect(events.map((e) => e.event)).toMatchObject([
            { notification: { title: input.title, body: input.body } },
          ]);
          expect(watchTurns(after)).toHaveLength(1);
        })
      );
    } finally {
      removeTempDir(dir);
    }
  }
);

test("an unfiled prose question wakes the Navigator and tells the Lead to re-ask", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* leadSays("A) SQLite\nB) Postgres");
      const ended = yield* leadEnds("Ready when you are.");
      yield* wait(() => Effect.succeed(watchTurns(w).length === 1 && leadTurns(w).length === 2));
      expect(watchTurns(w)[0]!.trigger).toMatchObject({ leadTurnIds: [ended] });
      expect(watchTurns(w)[0]!.prompt).toContain("> A) SQLite\n> B) Postgres");
      expect(leadTurns(w)[1]!.prompt).toContain("Re-ask the user with `ask`");
    })
  );
});

test("a typed blocking Lead question wakes once and suppresses the prose backstop for that Turn", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* (yield* Constellations).command(
        { kind: "session", sessionId: LEAD },
        commandId(),
        C.LeadAsk.make({
          constellationId: CID,
          text: "Which database should we use?",
          blocking: true,
        })
      );
      yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
      expect(watchTurns(w)[0]!.prompt).toContain(
        "Lead (task: @lead) asks (questionId q1, blocking)"
      );
      yield* observeWatch(watchTurns(w)[0]!.id);
      yield* finishObserved(NAV, "completed", yield* clock);
      yield* leadEndsObserved("A) SQLite\nB) Postgres");
      yield* TestClock.adjust(60_000);
      yield* delivery.flush();
      expect(watchTurns(w)).toHaveLength(1);
      expect(leadTurns(w)).toHaveLength(1);
    })
  );
});

test("a Lead reply to a delivery from the Navigator wakes it without a second message", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      const first = yield* leadEnds("Routine progress.");
      yield* (yield* Constellations).command(
        { kind: "session", sessionId: NAV },
        commandId(),
        C.Message.make({
          constellationId: CID,
          target: MessageTarget.cases.Lead.make({}),
          text: "Check the result.",
        })
      );
      yield* wait(() => Effect.succeed(leadTurns(w).length === 2));
      const reply = yield* leadEnds("All results match.");
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
      expect(watchTurns(w)[0]!.trigger).toMatchObject({ leadTurnIds: [first, reply] });
      expect(watchTurns(w)[0]!.prompt).toContain("All results match.");
    })
  );
});

test.each(["cap", "check"] as const)(
  "a Loop stop (%s) wakes the attached Navigator",
  async (cause) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* navigated;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        const ended = yield* leadEnds("Loop progress.");
        const at = yield* clock;
        yield* (yield* EventStore).commit({
          commandId: null,
          decide: (model) =>
            Effect.succeed([
              DomainEvent.cases.LoopStopped.make({
                constellationId: CID,
                revision: model.constellations.get(CID)!.graph.revision + 1,
                taskId: A,
                round: 1,
                at,
                cause,
              }),
            ]),
        });
        yield* delivery.flush();
        yield* TestClock.adjust(2000);
        yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
        expect(watchTurns(w)[0]!.trigger).toMatchObject({ leadTurnIds: [ended] });
        expect(watchTurns(w)[0]!.prompt).toContain("Wake: Loop stopped.");
        expect((yield* record).graph.navigatorSessionId).toBe(NAV);
      })
    );
  }
);

test("a direct Lead message wakes the Navigator with its pending digest, not the Lead", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      const first = yield* leadEndsObserved("Planned.");
      yield* send(LEAD, "Continue");
      const second = yield* leadEndsObserved("Workers dispatched.");
      yield* TestClock.adjust(60_000);
      yield* delivery.flush();
      expect(watchTurns(w)).toHaveLength(0);
      const leadBefore = leadTurns(w).length;
      const store = yield* EventStore;
      const cut = (yield* store.model).sequence;
      yield* (yield* Constellations).command(
        { kind: "session", sessionId: LEAD },
        commandId(),
        C.Message.make({
          constellationId: CID,
          target: MessageTarget.cases.Navigator.make({}),
          text: "Please check the input format.",
        })
      );
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
      expect(watchTurns(w)[0]!.trigger).toMatchObject({ leadTurnIds: [first, second] });
      const watch = watchTurns(w)[0]!;
      expect(watch.prompt).toContain("Please check the input format.");
      yield* observeWatch(watch.id);
      expect(leadTurns(w)).toHaveLength(leadBefore);

      const starts = yield* store.readEvents({
        after: cut,
        upTo: (yield* store.model).sequence,
        sessionId: LEAD,
        eventTypes: ["TurnStarted"],
      });

      expect(starts).toEqual([]);
    })
  );
});

test("a committed Lead handover wakes the Navigator and includes the former Lead's digest", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      const ended = yield* leadEnds("Old Lead summary.");
      const store = yield* EventStore;
      yield* store.commit({
        commandId: null,
        decide: (model) =>
          Effect.succeed([
            DomainEvent.cases.LeadChanged.make({
              constellationId: CID,
              revision: model.constellations.get(CID)!.graph.revision + 1,
              from: LEAD,
              to: SessionId.make("replacement"),
              summary: "",
              requestId: null,
            }),
          ]),
      });
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
      expect(watchTurns(w)[0]!.trigger).toMatchObject({ leadTurnIds: [ended] });
      expect(watchTurns(w)[0]!.prompt).toContain("Wake: handover.");
    })
  );
});

test.each(["user", "lead"] as const)("a question-only Watch replays a %s title", async (author) => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      const delivery = yield* caughtUp(w);
      const { memoryPrivacy } = yield* EventStore;
      memoryPrivacy.bindShares(Effect.succeed([]));
      yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(LEAD));
      const graphs = yield* Constellations;
      yield* graphs.command(
        author === "user" ? user : { kind: "session", sessionId: LEAD },
        commandId(),
        C.Plan.make({
          constellationId: CID,
          operations: [PlanOperation.cases.Add.make({ task: task(A) })],
        })
      );
      yield* graphs.command(
        { kind: "session", sessionId: LEAD },
        commandId(),
        C.Dispatch.make({
          constellationId: CID,
          tasks: [
            { taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: WORKER }) },
          ],
        })
      );
      yield* delivery.flush();
      expect(watchWindow(yield* record)).toBeNull();
      yield* TestClock.adjust(60_000);
      yield* delivery.flush();
      expect(watchTurns(w)).toHaveLength(1);
      const leadBefore = leadTurns(w).length;
      yield* graphs.command(
        { kind: "session", sessionId: WORKER },
        commandId(),
        C.WorkerAsk.make({
          constellationId: CID,
          attemptId: AttemptId.make("a1"),
          question: new ConstellationQuestion({
            id: "base",
            text: "Which base branch?",
            to: "user",
            blocking: true,
          }),
        })
      );
      // Blocking: no debounce.
      yield* wait(() => Effect.succeed(watchTurns(w).length === 2));
      const turn = watchTurns(w)[1]!;
      yield* observeWatch(turn.id);
      expect(turn.prompt).toContain('A declared · "A".');
      expect(memoryPrivacy.exposed(NAV)).toBe(author === "lead");
      expect(turn.trigger).toMatchObject({ leadTurnIds: [] });
      expect(turn.prompt).toContain('"Build" · a question for the user');
      expect(turn.prompt).toContain(
        "Questions waiting on the user:\nA asks (questionId base, blocking): Which base branch?"
      );
      yield* finishObserved(NAV, "completed", yield* clock);
      expect(watchWindow(yield* record)).toBeNull();
      yield* TestClock.adjust(60_000);
      yield* delivery.flush();
      expect(watchTurns(w)).toHaveLength(2);
      expect(leadTurns(w)).toHaveLength(leadBefore);

      const open = (yield* record).graph.openQuestions[0]!;
      yield* graphs.command(
        { kind: "session", sessionId: NAV },
        commandId(),
        C.Escalate.make({
          constellationId: CID,
          attemptId: open.attemptId,
          questionId: open.question.id,
        })
      );
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* wait(() => Effect.succeed(watchTurns(w).length === 3));
      const escalated = watchTurns(w)[2]!;
      yield* observeWatch(escalated.id);
      expect(escalated.prompt).toContain("escalated: only the user answers");
      expect(leadTurns(w)).toHaveLength(leadBefore);
    })
  );
});

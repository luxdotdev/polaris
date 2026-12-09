import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AttemptId,
  CommandId,
  ConstellationQuestion,
  ConstellationSettings,
  DomainEvent,
  MessageTarget,
  PlanOperation,
  SessionId,
  SetConstellationStateAction,
  TurnItem,
  TurnTrigger,
  WorkerPlacement,
  Workspace,
  watchTriggered,
} from "@polaris/protocol";
import { Clock, Effect, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { A, AT, C, CID, WS, report, task } from "../../engine/constellation.testing.ts";
import { recoverSession } from "../../engine/recovery.constellation.ts";
import { notifier } from "../../mcp/sessions/notify.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { navigatorLeadId } from "../navigator/index.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, send, session, setup, signal, wait, world, WORKER } from "./testing.ts";
import { NAVIGATOR_DIGEST_CEILING_MS } from "./watch.ts";

const NAV = SessionId.make("navigator");

const LEAD = navigatorLeadId(CID);

const user = { kind: "user" as const };

const commandId = () => CommandId.make(crypto.randomUUID());

/** The Clock's time, as the graph's commands read it. */
const clock = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

/** A Constellation the Navigator started: its Lead is working on the brief. */
const navigated = Effect.gen(function* () {
  // Session commits read the wall clock; start the Clock the graph reads beside it.
  yield* TestClock.setTime(Date.now());
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: true,
            worktreeRoot: "/tmp/trees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...[NAV, WORKER].map((id) =>
          DomainEvent.cases.SessionCreated.make({ session: session(id) })
        ),
      ]),
  });
  yield* (yield* Constellations).command(
    { kind: "session", sessionId: NAV },
    commandId(),
    C.Plan.make({
      constellationId: CID,
      start: {
        workspaceId: WS,
        name: "Build",
        leadSessionId: NAV,
        settings: new ConstellationSettings({ navigator: true }),
      },
      operations: [],
    })
  );
});

const leadSays = Effect.fnUntraced(function* (text: string) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(LEAD)!.turns.find((t) => t.status === "working")!;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: LEAD,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({ id: crypto.randomUUID(), text }),
        }),
      ]),
  });

  return turn.id;
});

/** The Lead's working Turn says `text` and ends. */
const leadEnds = Effect.fnUntraced(function* (text: string) {
  const id = yield* leadSays(text);
  yield* finish(LEAD, "completed", yield* clock);

  return id;
});

const leadTurn = Effect.fnUntraced(function* (text: string) {
  yield* send(LEAD, "Continue");

  return yield* leadEnds(text);
});

const watchTurns = (w: ReturnType<typeof world>) =>
  w.turns.filter((t) => t.sessionId === NAV && watchTriggered(t.trigger));

const leadTurns = (w: ReturnType<typeof world>) => w.turns.filter((t) => t.sessionId === LEAD);

const record = Effect.gen(function* () {
  return (yield* (yield* EventStore).model).constellations.get(CID)!;
});

/** The first watch, delivered and ended, so a test starts from a Navigator that has caught up. */
const caughtUp = Effect.fnUntraced(function* (w: ReturnType<typeof world>) {
  yield* navigated;
  const delivery = yield* ConstellationDelivery;
  yield* delivery.start();
  yield* leadEnds("Planned.");
  yield* delivery.flush();
  yield* TestClock.adjust(NAVIGATOR_DIGEST_CEILING_MS);
  yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
  yield* finish(NAV, "completed", yield* clock);
  yield* delivery.flush();

  return delivery;
});

test("routine Lead Turns stay queued until the ceiling measured from the first Turn", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      const attached = (yield* record).watch!.revision;
      expect(yield* delivery.pendingTimers).toBe(0);
      const first = yield* leadEnds("I planned three Tasks.");
      yield* delivery.flush();
      expect(yield* delivery.pendingTimers).toBe(1);
      yield* TestClock.adjust(60_000);
      expect(watchTurns(w)).toHaveLength(0);
      const second = yield* leadTurn("The database decision is still open.");

      const status = yield* (yield* Constellations).status(
        { kind: "session", sessionId: NAV },
        CID,
        false
      );

      expect(status.summary).toContain("Navigator digest: 2 Lead Turns waiting.");
      yield* delivery.flush();
      yield* TestClock.adjust(29 * 60_000 - 1);
      expect(watchTurns(w)).toHaveLength(0);
      yield* TestClock.adjust(1);
      yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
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
        "The Lead's last message:\nThe database decision is still open."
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
      yield* delivery.flush();
      yield* TestClock.adjust(60000);
      expect(watchTurns(w)).toHaveLength(1);
      expect(yield* delivery.pendingTimers).toBe(0);
    })
  );
});

test("a working Navigator hears the Lead's Turn inside its own, recorded as steered", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* send(NAV, "What is the Lead doing?");
      yield* signal(NAV, { type: "harness.opened" });
      const working = (yield* (yield* EventStore).model).sessions.get(NAV)!.turns.at(-1)!;
      const ended = yield* leadEnds("Dispatched A.");
      yield* delivery.flush();
      yield* TestClock.adjust(NAVIGATOR_DIGEST_CEILING_MS);
      yield* wait(() => Effect.succeed(w.steers.length === 1));
      expect(w.steers[0]).toContain("This update arrived during your Turn.");
      expect(w.steers[0]).toContain("The Lead's last message:\nDispatched A.");
      expect(watchTurns(w)).toHaveLength(0);
      expect((yield* record).watch!.watched).toEqual(new Set([ended]));

      const watched = (yield* (yield* EventStore).readConstellationEvents({
        constellationId: CID,
        after: 0,
        upTo: Number.MAX_SAFE_INTEGER,
      })).findLast((e) => Predicate.isTagged(e.event, "NavigatorWatched"))?.event;

      expect(watched).toMatchObject({ turnId: working.id, steered: true });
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
    const w = world(":memory:", { canSteer: false });
    await w.run(
      Effect.gen(function* () {
        yield* navigated;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* leave;
        const first = yield* leadEnds("Planned.");
        yield* delivery.flush();
        yield* TestClock.adjust(30000);
        const second = yield* leadTurn("Dispatched.");
        yield* delivery.flush();
        yield* TestClock.adjust(NAVIGATOR_DIGEST_CEILING_MS);
        expect(w.turns.filter((t) => t.sessionId === NAV)).toHaveLength(0);

        // The user comes back: their Turn runs first, then the one coalesced wake.
        yield* send(NAV, "Back");
        yield* delivery.flush();
        expect(watchTurns(w)).toHaveLength(0);
        yield* finish(NAV, "completed", yield* clock);
        yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
        expect(watchTurns(w)[0]!.trigger).toMatchObject({ leadTurnIds: [first, second] });

        // A later return with nothing pending wakes no one.
        yield* finish(NAV, "completed", yield* clock);
        yield* send(NAV, "Thanks");
        yield* finish(NAV, "completed", yield* clock);
        yield* delivery.flush();
        yield* TestClock.adjust(60000);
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
    let ended = "";
    let restartAt = 0;
    await world(file).run(
      Effect.gen(function* () {
        yield* navigated;
        yield* (yield* ConstellationDelivery).start();
        ended = yield* leadEnds("Planned before the restart.");
        yield* (yield* ConstellationDelivery).flush();
        yield* TestClock.adjust(25 * 60_000);
        restartAt = yield* Clock.currentTimeMillis;
        expect((yield* record).watch!.watched.size).toBe(0);
      })
    );

    const restarted = world(file);
    await restarted.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(restartAt);
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        const status = yield* (yield* Constellations).status(user, CID, false);
        expect(status.summary).toContain("Navigator digest: 1 Lead Turn waiting.");
        yield* TestClock.adjust(5 * 60_000 - 1);
        expect(watchTurns(restarted)).toHaveLength(0);
        yield* TestClock.adjust(1);
        yield* wait(() => Effect.succeed(watchTurns(restarted).length === 1));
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
      expect(watchTurns(w)[0]?.prompt).toContain("First message\nSecond message");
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
        yield* wait(() => Effect.succeed(watchTurns(restarted).length === 1));
        expect(watchTurns(restarted).map((t) => t.trigger)).toMatchObject([{ leadTurnIds: [] }]);
        expect(watchTurns(restarted)[0]!.prompt).toContain("the Constellation ended");
        yield* finish(NAV, "completed", yield* clock);
        yield* delivery.flush();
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
          yield* notices.notify(NAV, input, commandId());
          yield* notices.notify(NAV, input, commandId());
          yield* finish(NAV, "completed", yield* clock);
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
      expect(watchTurns(w)[0]!.prompt).toContain("A) SQLite\nB) Postgres");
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
      yield* finish(NAV, "completed", yield* clock);
      yield* leadEnds("A) SQLite\nB) Postgres");
      yield* delivery.flush();
      yield* TestClock.adjust(60_000);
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
      const first = yield* leadEnds("Planned.");
      const second = yield* leadTurn("Workers dispatched.");
      yield* delivery.flush();
      yield* TestClock.adjust(60_000);
      expect(watchTurns(w)).toHaveLength(0);
      const leadBefore = leadTurns(w).length;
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
      expect(watchTurns(w)[0]!.prompt).toContain("Please check the input format.");
      expect(leadTurns(w)).toHaveLength(leadBefore);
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

test("a Worker's question to the user wakes the Navigator with no Lead Turn, and never the Lead", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      const delivery = yield* caughtUp(w);
      const graphs = yield* Constellations;
      yield* graphs.command(
        { kind: "session", sessionId: LEAD },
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
      yield* TestClock.adjust(60000);
      // Graph changes alone arm nothing.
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
      expect(turn.trigger).toMatchObject({ leadTurnIds: [] });
      expect(turn.prompt).toContain("Build · a question for the user");
      expect(turn.prompt).toContain(
        "Questions waiting on the user:\nA asks (questionId base, blocking): Which base branch?"
      );
      yield* finish(NAV, "completed", yield* clock);
      yield* delivery.flush();
      yield* TestClock.adjust(60000);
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
      expect(watchTurns(w)[2]!.prompt).toContain("escalated: only the user answers");
      expect(leadTurns(w)).toHaveLength(leadBefore);
    })
  );
});

test("a Lead digest Turn carries the ConstellationDigest trigger", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* (yield* Constellations).command(
        { kind: "session", sessionId: WORKER },
        commandId(),
        C.WorkerClaim.make({
          constellationId: CID,
          attemptId: AttemptId.make("a1"),
          claim: report(),
        })
      );
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      expect(w.turns[0]!.trigger).toEqual(
        TurnTrigger.cases.ConstellationDigest.make({ constellationId: CID })
      );
    })
  );
});

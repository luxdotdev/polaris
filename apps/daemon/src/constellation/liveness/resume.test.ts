import { expect, test } from "bun:test";
import {
  Command,
  ConstellationEvent,
  ConstellationId,
  ReviewAction,
  SessionId,
  SetConstellationStateAction,
  TurnId,
  TurnTrigger,
  type Attempt,
} from "@polaris/protocol";
import { Deferred, Effect, Exit, Layer, Scope } from "effect";
import { C, CID, G, LEAD, ctx, draft, task } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { CONTINUE_PROMPT } from "../../engine/decider.ts";
import { Engine } from "../../engine/Engine.ts";
import { waitFor, waitUntil } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { EventStore } from "../../store/EventStore.ts";
import { resetReceipt } from "../../store/resetReceipt.ts";
import { hasWorkerAdmission, registerWorkerAdmission } from "../../resources/workerAdmission.ts";
import { ConstellationRuntime } from "../runtime.ts";
import { workingAttemptsLayer } from "../working.ts";
import { ConstellationHarness } from "../composition/attachments.ts";
import { loadLegacyHold, paired, retiredMirror } from "./quota.testing.ts";
import {
  RESET_MS,
  assign,
  type Fixture,
  fixture,
  openTurn,
  ownerCommand,
  plan,
  run,
  seed,
  settle,
  worker,
} from "./resume.testing.ts";

const gate = { task: task(G, [], "gate"), attempt: draft(G, "gate", LEAD) };

const pair = { task: paired, attempt: worker };

const mountAdmission = Effect.fnUntraced(function* (f: Fixture) {
  const store = yield* EventStore;

  const layer = yield* Layer.build(
    workingAttemptsLayer({
      runtime: yield* ConstellationRuntime,
      acquireWorker: f.acquire,
      startWorker: () => Effect.void,
      resumeWorker: () => Effect.void,
      failed: () => Effect.void,
    }).pipe(Layer.provide(Layer.succeed(EventStore)(store)))
  );

  return yield* Effect.provide(ConstellationRuntime, layer);
});

const mountAttempt = (f: Fixture) =>
  mountAdmission(f).pipe(Effect.flatMap((runtime) => runtime.resumeWorking()));

const startAttempt = Effect.fnUntraced(function* (f: Fixture, seat: typeof pair = pair) {
  yield* seed(seat.attempt.sessionId);
  yield* plan(seat.task);
  yield* assign(seat.attempt);
  yield* mountAttempt(f);
  yield* waitUntil(() => f.held() === 1);
});

const assertResumed = Effect.fnUntraced(function* (f: Fixture, id: SessionId, turnId: TurnId) {
  yield* waitUntil(() => f.driver.latest(id)?.turns.length === 2);
  expect(f.driver.latest(id)!.turns[1]).toMatchObject({ turnId, prompt: CONTINUE_PROMPT });
});

const assertNotResumed = Effect.fnUntraced(function* (f: Fixture, id: SessionId, turnId: TurnId) {
  const store = yield* EventStore;
  const model = yield* store.model;
  expect(model.sessions.get(id)?.session.state).toBe("limited");
  expect(
    f.driver.sessions.flatMap((session) => session.turns).filter((turn) => turn.turnId === turnId)
  ).toHaveLength(1);
  expect(yield* store.hasCommandReceipt(resetReceipt(id, turnId, 0))).toBe(false);
});

test.each(["lead", "late lead", "mirrored worker"] as const)(
  "%s resumes its held Turn at reset",
  (seat) =>
    run((f) =>
      Effect.gen(function* () {
        const id = seat === "mirrored worker" ? worker.sessionId : LEAD;
        yield* seed(id);

        if (seat === "lead") yield* plan(paired);

        if (seat === "mirrored worker") {
          const store = yield* EventStore;
          yield* registerWorkerAdmission(
            store,
            id,
            yield* Scope.Scope,
            f.acquire(),
            Effect.succeed(false),
            () => ({ attemptId: worker.id, mirrored: true, eligible: true })
          );
          store.setTurnAttemptSource?.((id) => (id === worker.sessionId ? worker.id : null));
        }

        const turnId = yield* openTurn(f, id);
        const limited = yield* f.holdLimit(id, turnId);
        expect(limited.sessions.get(id)?.session.resumeAtReset).toBe(false);

        if (seat === "late lead") {
          yield* Effect.sleep(10);
          expect(f.armed()).toBe(false);
          yield* plan(paired);
        }

        yield* waitUntil(f.armed, 500, "the reset is scheduled");
        yield* f.clock.adjust(RESET_MS - 1);
        expect(f.driver.latest(id)?.turns).toHaveLength(1);
        yield* f.clock.adjust(1);
        yield* assertResumed(f, id, turnId);

        if (seat === "mirrored worker") expect(f.held()).toBe(1);
      })
    )
);

const setState = Effect.fnUntraced(function* (action: SetConstellationStateAction) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const decision = decideConstellation(
        model.constellations.get(CID),
        C.SetState.make({ constellationId: CID, action }),
        ctx()
      );

      expect(decision.rejection).toBeNull();

      return Effect.succeed(decision.events);
    },
  });
});

const navigator = SessionId.make("navigator");

const attachNavigator = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        ConstellationEvent.cases.NavigatorAttached.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          sessionId: navigator,
        }),
      ]),
  });
});

test.each([LEAD, navigator, worker.sessionId])("Pause withholds a Limited %s until Resume", (id) =>
  run((f) =>
    Effect.gen(function* () {
      yield* startAttempt(f);

      if (id !== worker.sessionId) {
        yield* seed(id);
        yield* ownerCommand(
          Command.cases.SetResumeAtReset.make({ sessionId: id, resumeAtReset: true })
        );
      }

      if (id === navigator) yield* attachNavigator;

      const turnId = yield* openTurn(f, id, id === worker.sessionId ? worker : undefined);
      yield* f.holdLimit(id, turnId);
      yield* waitUntil(f.armed);
      yield* setState(SetConstellationStateAction.cases.Pause.make({}));
      yield* f.clock.adjust(RESET_MS);
      yield* Effect.sleep(25);
      yield* assertNotResumed(f, id, turnId);
      yield* setState(SetConstellationStateAction.cases.Resume.make({}));
      yield* assertResumed(f, id, turnId);
    })
  )
);

test("Pause also withholds the worker Continue that already joined the Host FIFO", () =>
  run((f) =>
    Effect.gen(function* () {
      yield* startAttempt(f);
      const id = worker.sessionId;
      const turnId = yield* openTurn(f, id, worker);
      yield* f.holdLimit(id, turnId);
      yield* waitUntil(() => f.armed() && f.held() === 0);
      const returnSlot = yield* f.borrow;
      yield* f.clock.adjust(RESET_MS);
      yield* waitUntil(() => f.requests() === 2);
      yield* setState(SetConstellationStateAction.cases.Pause.make({}));
      yield* returnSlot;
      yield* Effect.sleep(25);
      yield* assertNotResumed(f, id, turnId);
      yield* setState(SetConstellationStateAction.cases.Resume.make({}));
      yield* assertResumed(f, id, turnId);
    })
  ));

const holdLead = Effect.fnUntraced(function* (f: Fixture, name: string, resetsAt?: string) {
  const id = SessionId.make(name);
  yield* seed(id);
  yield* plan(paired, id, ConstellationId.make(name));
  const turnId = yield* openTurn(f, id);
  yield* f.holdLimit(id, turnId, resetsAt);

  return { id, turnId };
});

const resetAfterWorkers = new Date(RESET_MS + 1_000).toISOString();

const setupLaterLeads = (f: Fixture) =>
  Effect.forEach(["first-lead", "second-lead"], (name) => holdLead(f, name, resetAfterWorkers));

const holdTwoWorkers = Effect.fnUntraced(function* (f: Fixture) {
  const admission = yield* mountAdmission(f);

  for (const name of ["first-worker", "second-worker"]) {
    const id = SessionId.make(name);
    const constellationId = ConstellationId.make(name);
    const attempt = draft(worker.taskId, name, id);
    yield* seed(id);
    yield* plan(paired, LEAD, constellationId);
    yield* assign(attempt, constellationId);
    yield* admission.resumeWorking();
    yield* waitUntil(() => f.held() === 1);
    yield* f.holdLimit(id, yield* openTurn(f, id, attempt));
    yield* waitUntil(() => f.held() === 0);
  }
});

test("a Lead reset can hand off while both worker resets wait for the occupied Host slot", () =>
  run((f) =>
    Effect.gen(function* () {
      yield* holdTwoWorkers(f);
      const lead = yield* holdLead(f, "later-lead", resetAfterWorkers);
      const returnSlot = yield* f.borrow;
      yield* (yield* Engine).refreshLimitResumes ?? Effect.void;
      yield* f.clock.adjust(RESET_MS);
      yield* waitUntil(() => f.requests() === 4, 500, "both workers joined the Host FIFO");
      yield* f.clock.adjust(1_000);
      yield* assertResumed(f, lead.id, lead.turnId);
      const store = yield* EventStore;
      const model = yield* store.model;
      expect(model.sessions.get(SessionId.make("first-worker"))?.session.state).toBe("limited");
      expect(model.sessions.get(SessionId.make("second-worker"))?.session.state).toBe("limited");
      yield* returnSlot;
    })
  ));

const blockHandoffs = () => {
  const release = Deferred.makeUnsafe<void>();
  let count = 0;

  return {
    count: () => count,
    release: Deferred.succeed(release, undefined),
    beforeSend: ({ prompt }: { prompt: string }) =>
      prompt !== CONTINUE_PROMPT
        ? Effect.void
        : Effect.sync(() => {
            count++;
          }).pipe(Effect.andThen(Deferred.await(release))),
  };
};

test("a worker yields its newly granted slot when the handoff limit fills while queued", () => {
  const handoffs = blockHandoffs();

  return run(
    (f) =>
      Effect.gen(function* () {
        yield* setupLaterLeads(f);
        yield* startAttempt(f);
        const id = worker.sessionId;
        const turnId = yield* openTurn(f, id, worker);
        yield* f.holdLimit(id, turnId);
        yield* waitUntil(() => f.held() === 0);
        const returnSlot = yield* f.borrow;
        yield* (yield* Engine).refreshLimitResumes ?? Effect.void;
        yield* f.clock.adjust(RESET_MS);
        yield* waitUntil(() => f.requests() === 2);
        yield* f.clock.adjust(1_000);
        yield* waitUntil(() => handoffs.count() === 2);

        yield* returnSlot;
        yield* waitUntil(
          () => f.grants() === 2 && f.held() === 0,
          500,
          "the queued worker received and yielded the slot"
        );
        yield* Effect.scoped(
          f.acquire().pipe(
            Effect.timeout("500 millis"),
            Effect.tap(() => assertNotResumed(f, id, turnId))
          )
        );
        expect(handoffs.count()).toBe(2);
        yield* handoffs.release;
        yield* assertResumed(f, id, turnId);
      }),
    undefined,
    handoffs.beforeSend
  );
});

test("a Limited worker waiting for reset handoff does not reserve a Host FIFO slot", () => {
  const handoffs = blockHandoffs();
  const laterReset = RESET_MS + 1_000;

  return run(
    (f) =>
      Effect.gen(function* () {
        for (const name of ["first-lead", "second-lead"]) yield* holdLead(f, name);

        yield* startAttempt(f);
        const id = worker.sessionId;
        const turnId = yield* openTurn(f, id, worker);
        yield* f.holdLimit(id, turnId, new Date(laterReset).toISOString());
        yield* waitUntil(() => f.held() === 0);
        yield* (yield* Engine).refreshLimitResumes ?? Effect.void;
        yield* f.clock.adjust(RESET_MS);
        yield* waitUntil(() => handoffs.count() === 2);

        yield* f.clock.adjust(laterReset - RESET_MS);
        yield* setState(SetConstellationStateAction.cases.Pause.make({}));
        yield* Effect.scoped(
          f.acquire().pipe(
            Effect.timeout("500 millis"),
            Effect.tap(() => assertNotResumed(f, id, turnId))
          )
        );
        expect(f.requests()).toBe(2);
        expect(handoffs.count()).toBe(2);

        yield* handoffs.release;
        yield* setState(SetConstellationStateAction.cases.Resume.make({}));
        yield* assertResumed(f, id, turnId);
      }),
    undefined,
    handoffs.beforeSend
  );
});

test("a quota report confirms an already requested Lead Stop instead of resuming it", () =>
  run((f) =>
    Effect.gen(function* () {
      yield* seed(LEAD);
      yield* plan(paired);
      const turnId = yield* openTurn(f, LEAD);
      yield* ownerCommand(Command.cases.Interrupt.make({ sessionId: LEAD }));
      yield* waitUntil(() => f.driver.latest(LEAD)?.interrupts === 1);
      const stopped = yield* f.holdLimit(LEAD, turnId);
      expect(stopped.sessions.get(LEAD)?.session.state).toBe("idle");
      expect(stopped.sessions.get(LEAD)?.session.limitResetsAt).toBeNull();
      yield* f.clock.adjust(RESET_MS);
      expect(f.driver.latest(LEAD)?.turns).toHaveLength(1);
    })
  ));

test.each([false, true])(
  "a quiescent pair releases its slot and re-enters FIFO (stopped: %s)",
  (stopped) =>
    run((f) =>
      Effect.gen(function* () {
        yield* startAttempt(f);
        const id = worker.sessionId;
        const turnId = yield* openTurn(f, id, worker);
        const limited = yield* f.holdLimit(id, turnId);
        expect(limited.constellations.get(CID)?.graph.attempts[0]).toMatchObject({
          id: worker.id,
          state: "working",
        });
        yield* waitUntil(() => f.armed() && f.held() === 0);
        const returnSlot = yield* f.borrow;
        yield* f.clock.adjust(RESET_MS);
        yield* waitUntil(() => f.requests() === 2);
        expect(f.driver.latest(id)?.turns).toHaveLength(1);

        if (stopped) {
          const store = yield* EventStore;
          yield* settle(worker);
          yield* waitUntil(
            () => !hasWorkerAdmission(store, id),
            500,
            "the queued admission is retired"
          );
          yield* returnSlot;
          yield* assertNotResumed(f, id, turnId);

          return;
        }

        yield* returnSlot;
        yield* assertResumed(f, id, turnId);
        expect(f.held()).toBe(1);
      })
    )
);

test.each([pair, gate])("a retired $attempt.id cannot use the Session's reset policy", (seat) =>
  run((f) =>
    Effect.gen(function* () {
      yield* startAttempt(f, seat);
      const { attempt } = seat;
      const id = attempt.sessionId;
      const store = yield* EventStore;

      if (seat === pair)
        yield* ownerCommand(
          Command.cases.SetResumeAtReset.make({ sessionId: id, resumeAtReset: true })
        );
      const turnId = yield* openTurn(f, id, attempt);
      yield* f.holdLimit(id, turnId);
      yield* waitUntil(() => f.armed() && f.held() === 0);
      yield* settle(attempt);
      yield* waitUntil(() => !hasWorkerAdmission(store, id));
      yield* f.clock.adjust(RESET_MS);
      yield* Effect.sleep(25);
      yield* assertNotResumed(f, id, turnId);
    })
  )
);

const reviewStop = Effect.fnUntraced(function* (attempt: Attempt) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const graph = model.constellations.get(CID)!;
      const revision = graph.graph.attempts.find((a) => a.id === attempt.id)!.revision;

      const decision = decideConstellation(
        graph,
        C.Review.make({
          constellationId: CID,
          attemptId: attempt.id,
          revision,
          action: ReviewAction.cases.Stop.make({ reason: "Stop before quota report" }),
        }),
        ctx()
      );

      expect(decision.rejection).toBeNull();

      return Effect.succeed(decision.events);
    },
  });
});

test.each([
  { seat: pair, via: "settlement", stop: settle },
  { seat: pair, via: "Review Stop", stop: reviewStop },
  { seat: gate, via: "Review Stop", stop: reviewStop },
])("a quota report after $via cannot resume $seat.attempt.id", ({ seat, stop }) =>
  run((f) =>
    Effect.gen(function* () {
      yield* startAttempt(f, seat);
      const { attempt } = seat;
      const id = attempt.sessionId;
      const store = yield* EventStore;

      if (seat === pair)
        yield* ownerCommand(
          Command.cases.SetResumeAtReset.make({ sessionId: id, resumeAtReset: true })
        );
      const turnId = yield* openTurn(f, id, attempt);
      yield* stop(attempt);
      yield* waitUntil(() => !hasWorkerAdmission(store, id));
      yield* f.holdLimit(id, turnId);
      yield* (yield* Engine).refreshLimitResumes ?? Effect.void;
      yield* f.clock.adjust(RESET_MS);
      yield* Effect.sleep(25);
      yield* assertNotResumed(f, id, turnId);
    })
  )
);

test("a retired opted-in worker stays held after a Daemon restart", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture;
        const first = yield* Scope.fork(yield* Scope.Scope);
        const oldEngine = yield* Scope.provide(f.build, first);
        const id = worker.sessionId;

        const turnId = yield* Effect.gen(function* () {
          yield* startAttempt(f);
          yield* ownerCommand(
            Command.cases.SetResumeAtReset.make({ sessionId: id, resumeAtReset: true })
          );
          const turnId = yield* openTurn(f, id, worker);
          yield* f.holdLimit(id, turnId);
          yield* waitUntil(f.armed);
          yield* settle(worker);

          return turnId;
        }).pipe(Scope.provide(first), Effect.provide(oldEngine));

        yield* Scope.close(first, Exit.void);
        const engine = yield* f.build;
        yield* Effect.gen(function* () {
          yield* (yield* Engine).refreshLimitResumes ?? Effect.void;
          yield* f.clock.adjust(RESET_MS);
          yield* Effect.sleep(25);
          yield* assertNotResumed(f, id, turnId);
        }).pipe(Effect.provide(engine));
      })
    )
  ));

test.each([false, true])(
  "a reopened legacy worker Turn can only Continue manually (Review Stop: %s)",
  (stop) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* fixture;
          yield* loadLegacyHold(f.filename);
          const turnId = TurnId.make("seat:start");
          const engine = yield* f.build;
          const id = worker.sessionId;

          yield* Effect.gen(function* () {
            const store = yield* EventStore;
            expect(
              (yield* store.model).sessions.get(id)?.turns.at(-1)?.workerAttemptId
            ).toBeUndefined();
            yield* mountAttempt(f);
            yield* waitUntil(() => hasWorkerAdmission(store, id), 500, "legacy admission mounted");
            yield* ownerCommand(
              Command.cases.SetResumeAtReset.make({ sessionId: id, resumeAtReset: true })
            );
            const previous = f.driver.latest(id);
            yield* ownerCommand(Command.cases.Continue.make({ sessionId: id }));
            yield* waitUntil(
              () => f.driver.latest(id) !== previous && f.driver.latest(id)?.turns.length === 1
            );
            expect(f.driver.latest(id)?.turns[0]).toMatchObject({
              turnId,
              prompt: CONTINUE_PROMPT,
            });

            if (stop) {
              yield* reviewStop(worker);
              yield* waitUntil(() => !hasWorkerAdmission(store, id));
            }

            const held = yield* f.holdLimit(id, turnId);
            expect(held.sessions.get(id)?.turns.at(-1)?.workerAttemptId).toBeUndefined();
            yield* (yield* Engine).refreshLimitResumes ?? Effect.void;
            yield* f.clock.adjust(RESET_MS);
            yield* Effect.sleep(25);
            expect((yield* store.model).sessions.get(id)?.session.state).toBe("limited");
            expect(f.driver.sessions.flatMap((s) => s.turns)).toHaveLength(1);
            expect(yield* store.hasCommandReceipt(resetReceipt(id, turnId, 0))).toBe(false);
          }).pipe(Effect.provide(engine));
        })
      )
    )
);

test("a native Turn starting without admission is interrupted and does not consume the hold", () =>
  run((f) =>
    Effect.gen(function* () {
      yield* startAttempt(f);
      const id = worker.sessionId;
      const turnId = yield* openTurn(f, id, worker);
      yield* f.holdLimit(id, turnId);
      yield* waitUntil(() => f.held() === 0);
      const returnSlot = yield* f.borrow;
      const live = f.driver.latest(id)!;
      live.emit(HarnessEvent.TurnStarted({ turnId: TurnId.make("native"), prompt: null }));
      yield* waitFor(
        (model) => live.interrupts === 1 || model.sessions.get(id)?.session.state === "working"
      );
      expect(live.interrupts).toBe(1);
      yield* assertNotResumed(f, id, turnId);
      expect(f.requests()).toBe(1);
      yield* returnSlot;
      yield* waitUntil(f.armed);
      yield* f.clock.adjust(RESET_MS);
      yield* assertResumed(f, id, turnId);
    })
  ));

test("a pending native background report keeps admission and may start through the Session machine", () =>
  run((f) =>
    Effect.gen(function* () {
      yield* startAttempt(f);
      const id = worker.sessionId;
      const turnId = yield* openTurn(f, id, worker);
      const live = f.driver.latest(id)!;
      live.emit(HarnessEvent.BackgroundTasksChanged({ tasks: [], reportsPending: true }));
      yield* waitFor((model) => model.sessions.get(id)?.session.backgroundReportsPending === true);
      yield* f.holdLimit(id, turnId);
      yield* Effect.sleep(25);
      expect(f.held()).toBe(1);
      const native = TurnId.make("report");

      const trigger = TurnTrigger.cases.BackgroundTasksReported.make({
        tasks: [{ id: "completed-command", kind: "command" }],
      });

      live.emit(HarnessEvent.TurnStarted({ turnId: native, prompt: null, trigger }));
      const model = yield* waitFor((model) => model.sessions.get(id)?.turns.at(-1)?.id === native);
      expect(model.sessions.get(id)?.session.state).toBe("working");
      expect(model.sessions.get(id)?.turns.at(-1)).toMatchObject({ id: native, trigger });
      live.emit(HarnessEvent.TurnStarted({ turnId: native, prompt: null, trigger }));
      live.emit(
        HarnessEvent.TurnStarted({ turnId: TurnId.make("coalesced"), prompt: null, trigger })
      );

      live.emit(HarnessEvent.BackgroundTasksChanged({ tasks: [], reportsPending: false }));

      const settled = yield* waitFor(
        (model) => model.sessions.get(id)?.session.backgroundReportsPending === false
      );

      expect(settled.sessions.get(id)?.turns.map((turn) => turn.id)).toEqual([turnId, native]);
      expect(f.held()).toBe(1);
      expect(f.requests()).toBe(1);
    })
  ));

test("a Claude report arriving after Review Stop cannot start without a slot", () =>
  run((f) =>
    Effect.gen(function* () {
      yield* startAttempt(f);
      const id = worker.sessionId;
      const turnId = yield* openTurn(f, id, worker);
      const live = f.driver.latest(id)!;
      const store = yield* EventStore;
      live.emit(HarnessEvent.BackgroundTasksChanged({ tasks: [], reportsPending: true }));
      yield* waitFor((model) => model.sessions.get(id)?.session.backgroundReportsPending === true);
      yield* f.holdLimit(id, turnId);
      expect(f.held()).toBe(1);
      yield* reviewStop(worker);
      yield* waitUntil(() => !hasWorkerAdmission(store, id) && f.held() === 0);

      const trigger = TurnTrigger.cases.BackgroundTasksReported.make({
        tasks: [{ id: "completed-command", kind: "command" }],
      });

      live.emit(
        HarnessEvent.TurnStarted({
          turnId: TurnId.make("report-after-retirement"),
          prompt: null,
          trigger,
        })
      );

      const model = yield* waitFor(
        (model) => live.interrupts > 0 || model.sessions.get(id)?.session.state === "working"
      );

      const record = model.sessions.get(id)!;
      expect(record.session.state).toBe("limited");
      expect(record.turns.map((t) => t.id)).toEqual([turnId]);
      expect(live.interrupts).toBe(1);
    })
  ));

test("a fresh standalone Turn still resumes after a retired remote Existing assignment", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture;
        const mirror = yield* retiredMirror(worker);

        const engine = yield* f.build.pipe(
          Effect.provideService(ConstellationHarness, mirror.harness)
        );

        yield* Effect.gen(function* () {
          const id = worker.sessionId;
          yield* seed(id);
          yield* mirror.mount;
          const store = yield* EventStore;
          expect(hasWorkerAdmission(store, id)).toBe(false);
          expect((yield* store.model).constellations.size).toBe(0);
          yield* ownerCommand(
            Command.cases.SetResumeAtReset.make({ sessionId: id, resumeAtReset: true })
          );
          yield* ownerCommand(
            Command.cases.SendTurn.make({
              sessionId: id,
              prompt: "Fresh ordinary work",
              attachments: [],
            })
          );
          yield* waitUntil(() => f.driver.latest(id)?.turns.length === 1);
          const turnId = f.driver.latest(id)!.turns[0]!.turnId;
          yield* f.holdLimit(id, turnId);
          yield* (yield* Engine).refreshLimitResumes ?? Effect.void;
          yield* f.clock.adjust(RESET_MS);
          yield* assertResumed(f, id, turnId);
          expect((yield* store.model).sessions.get(id)?.session.state).toBe("working");
        }).pipe(Effect.provide(engine));
      })
    )
  ));

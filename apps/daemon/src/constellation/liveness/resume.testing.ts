import { join } from "node:path";
import { expect } from "bun:test";
import {
  Command,
  CommandId,
  type ConstellationId,
  DomainEvent,
  PlanOperation,
  SessionId,
  TaskId,
  type TurnId,
  WorkerPlacement,
  Workspace,
  type Attempt,
  type TaskDefinition,
} from "@polaris/protocol";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Latch,
  Layer,
  Predicate,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { AT, C, CID, LEAD, WS, ctx, draft } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { Engine } from "../../engine/Engine.ts";
import { decideSession } from "../../engine/session.ts";
import { engineLayer, fakeEngineParts, tempDir } from "../../engine/testing.ts";
import { HarnessEvent, type TurnInput } from "../../harness/HarnessDriver.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import { session } from "../delivery/testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { decideConstellationJournal } from "../journal.ts";
// Dispatch loads this on first use; loaded here, since the step scheduler can't see a pending import.
import "../../engine/resetHandoff.ts";

export const worker = draft(TaskId.make("S1-1"), "seat", SessionId.make("pair-worker"));

export const RESET_MS = 60_000;

export const resetAt = new Date(RESET_MS).toISOString();

export const seed = Effect.fnUntraced(function* (id: SessionId) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: Workspace.make({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: false,
            worktreeRoot: "/tmp/worktrees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...decideSession(undefined, { type: "session.fork", session: session(id, "claude") })
          .events,
      ]),
  });
});

export const plan = Effect.fnUntraced(function* (
  taskDefinition: TaskDefinition,
  leadSessionId: SessionId = LEAD,
  constellationId: ConstellationId = CID
) {
  const store = yield* EventStore;

  const planned = decideConstellation(
    undefined,
    C.Plan.make({
      constellationId,
      start: { workspaceId: WS, leadSessionId, name: "seats" },
      operations: [PlanOperation.cases.Add.make({ task: taskDefinition })],
    }),
    ctx()
  );

  yield* store.commit({ commandId: null, decide: () => Effect.succeed(planned.events) });
});

export const assign = Effect.fnUntraced(function* (
  attempt: Attempt,
  constellationId: ConstellationId = CID
) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const decision = decideConstellation(
        model.constellations.get(constellationId),
        C.Dispatch.make({
          constellationId,
          tasks: [
            {
              taskId: attempt.taskId,
              worker: WorkerPlacement.cases.Existing.make({ sessionId: attempt.sessionId }),
            },
          ],
        }),
        ctx({ attempts: [attempt] })
      );

      expect(decision.rejection).toBeNull();

      return Effect.succeed(decision.events);
    },
  });
});

export const settle = Effect.fnUntraced(function* (attempt: Attempt) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed(
        decideConstellationJournal(
          model.constellations.get(CID)!,
          { type: "settle", attemptId: attempt.id, outcome: "lost", reason: "stopped" },
          ctx()
        ).events
      ),
  });
});

const begin = Effect.fnUntraced(function* (id: SessionId, attempt?: Attempt) {
  const store = yield* EventStore;
  const record = (yield* store.model).sessions.get(id)!;

  const turn = newTurn(
    record.session,
    "Check the parser",
    new Date().toISOString(),
    attempt === undefined ? `${id}:lead-brief` : `${attempt.id}:start`
  );

  yield* store.commit({
    internalReceipt: attempt === undefined ? undefined : "startup",
    commandId: CommandId.make(turn.id),
    decide: () => Effect.succeed(decideSession(record, { type: "turn.send", turn }).events),
  });
  yield* (yield* Engine).runCommittedTurn(turn, turn.prompt);

  return turn.id;
});

export const ownerCommand = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: CommandId.make(command._tag), command, deviceLabel: "test" })
  );

export type WrapStore = (store: EventStore["Service"]) => EventStore["Service"];

type BeforeSend = (input: TurnInput) => Effect.Effect<void>;

export const awaitModel = Effect.fnUntraced(function* (predicate: (model: ReadModel) => boolean) {
  const store = yield* EventStore;

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const events = yield* store.subscribe({
        filter: (item) => Predicate.isTagged(item, "Event"),
      });

      return yield* Stream.concat(Stream.make(undefined), events).pipe(
        Stream.mapEffect(() => store.model),
        Stream.filter(predicate),
        Stream.runHead,
        Effect.map((found) => {
          if (Predicate.isTagged(found, "None"))
            throw new Error("Model subscription ended before the expected commit");

          return found.value;
        })
      );
    })
  );
});

const awaitValue = <A>(ref: SubscriptionRef.SubscriptionRef<A>, matches: (value: A) => boolean) =>
  SubscriptionRef.changes(ref).pipe(Stream.filter(matches), Stream.take(1), Stream.runDrain);

const withSleep = (clock: Clock.Clock, sleep: Clock.Clock["sleep"]): Clock.Clock => ({
  currentTimeMillis: clock.currentTimeMillis,
  currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
  currentTimeNanos: clock.currentTimeNanos,
  currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
  monotonicTimeNanos: clock.monotonicTimeNanos,
  monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
  sleep,
});

type AdjustableClock = Clock.Clock & Pick<TestClock.TestClock, "adjust">;

const makeFixture = Effect.fnUntraced(function* (
  wrapStore?: WrapStore,
  beforeSend?: BeforeSend,
  suppliedClock?: AdjustableClock
) {
  const clock = suppliedClock ?? (yield* TestClock.make());
  const { driver, fakes } = fakeEngineParts("claude");
  const filename = join(tempDir(), "state.sqlite");
  const slots = yield* Semaphore.make(1);
  const counts = yield* SubscriptionRef.make({ held: 0, grants: 0, requests: 0, canceled: 0 });
  const sends = yield* SubscriptionRef.make(0);
  const interrupts = yield* SubscriptionRef.make(0);
  const scheduled = new Map<number, Latch.Latch>();
  const durations = new Set<number>();
  let resetSchedules = 0;
  let markerCount = 0;
  const workerMarkers = new Map<SessionId, Deferred.Deferred<void>>();

  const observeWorker = (event: DomainEvent) =>
    Effect.suspend(() => {
      if (!Predicate.isTagged(event, "SessionStateChanged")) return Effect.void;
      const observed = workerMarkers.get(event.sessionId);

      return observed === undefined
        ? Effect.void
        : Deferred.succeed(observed, undefined).pipe(Effect.asVoid);
    });

  const drainWorkerEvents = Effect.gen(function* () {
    const store = yield* EventStore;
    const id = SessionId.make(`worker-observer-marker-${++markerCount}`);
    const observed = yield* Deferred.make<void>();
    workerMarkers.set(id, observed);
    yield* store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.SessionStateChanged.make({
            sessionId: id,
            state: "archived",
            reason: null,
          }),
        ]),
    });
    yield* Deferred.await(observed);
    workerMarkers.delete(id);
  });

  const scheduledSleep = (ms: number) => {
    const known = scheduled.get(ms);

    if (known !== undefined) return known;
    const created = Latch.makeUnsafe(false);
    scheduled.set(ms, created);

    return created;
  };

  const canceledTimers = yield* SubscriptionRef.make(0);

  const timed = withSleep(clock, (delay) => {
    const ms = Duration.toMillis(delay);

    if (ms === RESET_MS) resetSchedules++;
    durations.add(ms);

    return clock.sleep(delay).pipe(
      Effect.forkChild({ startImmediately: true }),
      Effect.flatMap((sleeper) =>
        scheduledSleep(ms).open.pipe(Effect.andThen(Fiber.join(sleeper)))
      ),
      Effect.onInterrupt(() =>
        ms === RESET_MS ? SubscriptionRef.update(canceledTimers, (count) => count + 1) : Effect.void
      )
    );
  });

  const wire = driver.driver;

  const observed = {
    ...driver,
    driver: {
      ...wire,
      open: (options: Parameters<typeof wire.open>[0]) =>
        wire.open(options).pipe(
          Effect.map((session) => ({
            ...session,
            sendTurn: (input: TurnInput, delivery?: Parameters<typeof session.sendTurn>[1]) =>
              (beforeSend?.(input) ?? Effect.void).pipe(
                Effect.andThen(session.sendTurn(input, delivery)),
                Effect.andThen(SubscriptionRef.update(sends, (count) => count + 1))
              ),
            interrupt: session.interrupt.pipe(
              Effect.tap(() => SubscriptionRef.update(interrupts, (count) => count + 1))
            ),
          }))
        ),
    },
  };

  const build = Layer.build(
    engineLayer({
      filename,
      fakes,
      drivers: [observed],
      ...(wrapStore && { wrapStore }),
    }).pipe(Layer.provide(Layer.succeed(Clock.Clock)(timed)))
  );

  const acquire = () =>
    Effect.uninterruptibleMask((restore) =>
      Effect.acquireRelease(
        SubscriptionRef.update(counts, (row) => ({ ...row, requests: row.requests + 1 })).pipe(
          Effect.andThen(restore(slots.take(1))),
          Effect.onInterrupt(() =>
            SubscriptionRef.update(counts, (row) => ({ ...row, canceled: row.canceled + 1 }))
          ),
          Effect.tap(() =>
            SubscriptionRef.update(counts, (row) => ({
              ...row,
              held: row.held + 1,
              grants: row.grants + 1,
            }))
          )
        ),
        () =>
          slots
            .release(1)
            .pipe(
              Effect.andThen(
                SubscriptionRef.update(counts, (row) => ({ ...row, held: row.held - 1 }))
              )
            )
      )
    ).pipe(Effect.asVoid);

  const holdLimit = (id: SessionId, turnId: TurnId, resetsAt = resetAt) =>
    Effect.gen(function* () {
      driver.latest(id)!.emit(
        HarnessEvent.TurnEnded({
          turnId,
          status: "failed",
          error: "Usage limit reached",
          limit: { resetsAt },
        })
      );

      return yield* awaitModel(
        (model) => model.sessions.get(id)?.turns.at(-1)?.status === "interrupted"
      );
    });

  return {
    clock,
    filename,
    driver,
    build,
    acquire,
    holdLimit,
    armed: () => resetSchedules > 0,
    resetSchedules: () => resetSchedules,
    drainWorkerEvents,
    observeWorker,
    awaitSleep: (ms: number) => scheduledSleep(ms).await,
    sleepScheduled: (ms: number) => durations.has(ms),
    waitForTimerCancel: awaitValue(canceledTimers, (count) => count > 0),
    held: () => SubscriptionRef.getUnsafe(counts).held,
    requests: () => SubscriptionRef.getUnsafe(counts).requests,
    awaitSlot: (
      matches: (row: {
        held: number;
        grants: number;
        requests: number;
        canceled: number;
      }) => boolean
    ) => awaitValue(counts, matches),
    awaitSend: (id: SessionId, count: number) =>
      awaitValue(
        sends,
        () =>
          driver.sessions
            .filter((session) => session.options.sessionId === id)
            .flatMap((session) => session.turns).length >= count
      ),
    awaitInterrupt: (id: SessionId) =>
      awaitValue(interrupts, () => (driver.latest(id)?.interrupts ?? 0) > 0),
    borrow: Effect.gen(function* () {
      const scope = yield* Scope.fork(yield* Scope.Scope);
      yield* Scope.provide(
        Effect.acquireRelease(slots.take(1), () => slots.release(1)),
        scope
      );

      return Scope.close(scope, Exit.void);
    }),
  };
});

export const fixture = makeFixture();

export const fixtureWith = makeFixture;

export type Fixture = Effect.Success<typeof fixture>;

export const run = <E>(
  scenario: (f: Fixture) => Effect.Effect<void, E, Scope.Scope | Engine | EventStore>,
  wrapStore?: WrapStore,
  beforeSend?: BeforeSend
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* makeFixture(wrapStore, beforeSend);
        const engine = yield* f.build;
        yield* scenario(f).pipe(Effect.provide(engine));
      })
    )
  );

type RunStep = <A, E>(effect: Effect.Effect<A, E, Scope.Scope | Engine | EventStore>) => Promise<A>;

export const runScheduled = async (
  beforeSend: BeforeSend,
  scenario: (f: Fixture, step: RunStep, advance: (ms: number) => Promise<void>) => Promise<void>
) => {
  const scheduler = new EffectStepScheduler();
  const scope = Scope.makeUnsafe();

  try {
    const clock = Object.assign(
      withSleep(scheduler.clock, (delay) => scheduler.clock.sleep(delay)),
      {
        adjust: (duration: Duration.Input) =>
          Effect.sync(() =>
            scheduler.advanceMs(Duration.toMillis(Duration.fromInputUnsafe(duration)))
          ),
      }
    );

    const f = await scheduler.runNow(
      Scope.provide(makeFixture(undefined, beforeSend, clock), scope)
    );

    const bootstrap = scheduler.fork(Scope.provide(f.build, scope));
    await scheduler.settleOrThrow(() => bootstrap.pollUnsafe() !== undefined);
    const engine = await Effect.runPromise(Fiber.join(bootstrap));
    await scenario(
      f,
      (effect) => scheduler.runNow(effect.pipe(Effect.provide(engine), Scope.provide(scope))),
      async (ms) => {
        scheduler.advanceMs(ms);
        await scheduler.settleOrThrow();
      }
    );
  } finally {
    try {
      await scheduler.runNow(Scope.close(scope, Exit.void));
    } finally {
      scheduler.teardown();
    }
  }
};

export const openTurn = Effect.fnUntraced(function* (f: Fixture, id: SessionId, attempt?: Attempt) {
  const turnId = yield* begin(id, attempt);
  yield* f.awaitSend(id, 1);

  return turnId;
});

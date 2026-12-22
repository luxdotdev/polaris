import { expect, test } from "bun:test";
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Semaphore, Predicate } from "effect";
import {
  AgentSession,
  CommandId,
  ConstellationId,
  ConstellationSettings,
  SetConstellationStateAction,
  DomainEvent,
  PlanOperation,
  SessionId,
  WorkerPlacement,
} from "@polaris/protocol";
import {
  A,
  AT,
  B,
  C,
  CID,
  LEAD,
  WS,
  ctx,
  draft,
  report,
  task,
} from "../engine/constellation.testing.ts";
import { decideConstellation } from "../engine/constellation.ts";
import { workingAttemptsLayer } from "./working.ts";
import { EventStore, StoreConfig } from "../store/EventStore.ts";
import { decideConstellationJournal } from "./journal.ts";
import { ConstellationRuntime } from "./runtime.ts";
import { TestClock } from "effect/testing";

test("committed hooks replay archives at startup and recover a dropped bounded observer", async () => {
  const observed: string[] = [];
  const firstLive = SessionId.make("first-live");
  const buffered = SessionId.make("buffered");
  const missed = SessionId.make("missed");

  const archived = (sessionId: SessionId) =>
    DomainEvent.cases.SessionStateChanged.make({ sessionId, state: "archived", reason: null });

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const replayed = yield* Deferred.make<void>();
        yield* store.commit({ commandId: null, decide: () => Effect.succeed([archived(LEAD)]) });

        const hooks = workingAttemptsLayer({
          runtime: {
            prepare: () =>
              Effect.succeed({
                attempts: [],
                newLeadSessionId: null,
                claimProbe: null,
                recordedChecks: [],
              }),
            afterCommit: () => Effect.void,
            resumeWorking: () => Effect.void,
          },
          acquireWorker: () => Effect.void,
          startWorker: () => Effect.void,
          resumeWorker: () => Effect.void,
          failed: () => Effect.void,
          eventCommitted: Effect.fnUntraced(function* (event) {
            if (!Predicate.isTagged(event, "SessionStateChanged")) return;
            observed.push(event.sessionId);

            if (event.sessionId === firstLive) {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
            }

            if (event.sessionId === missed) yield* Deferred.succeed(replayed, undefined);
          }),
        }).pipe(Layer.provide(Layer.succeed(EventStore)(store)));

        yield* Layer.build(hooks);
        expect(observed).toEqual([LEAD]);
        yield* store.commit({
          commandId: null,
          decide: () => Effect.succeed([archived(firstLive)]),
        });
        yield* Deferred.await(entered);
        yield* store.commit({
          commandId: null,
          decide: () => Effect.succeed([archived(buffered), archived(missed)]),
        });
        expect(yield* store.subscriberCount).toBe(0);
        yield* Deferred.succeed(release, undefined);
        yield* Deferred.await(replayed);
        expect(observed).toEqual([LEAD, firstLive, buffered, missed]);
      })
    ).pipe(
      Effect.provide(EventStore.layerSqlite(":memory:")),
      Effect.provideService(StoreConfig, { subscriberCapacity: 1 })
    )
  );
});

test("a startup replay that cannot read the log fails the build instead of hanging it", async () => {
  const unreadable = new Error('Expected "SessionCreated" | … at ["_tag"]');

  const exit = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const reading = yield* Deferred.make<void>();

        const hooks = workingAttemptsLayer({
          runtime: {
            prepare: () =>
              Effect.succeed({
                attempts: [],
                newLeadSessionId: null,
                claimProbe: null,
                recordedChecks: [],
              }),
            afterCommit: () => Effect.void,
            resumeWorking: () => Effect.void,
          },
          acquireWorker: () => Effect.void,
          startWorker: () => Effect.void,
          resumeWorker: () => Effect.void,
          failed: () => Effect.void,
        }).pipe(
          Layer.provide(
            // A newer Daemon's event in the log: this Daemon's schema can't decode it.
            Layer.succeed(EventStore)({
              ...store,
              readEvents: () =>
                Deferred.succeed(reading, undefined).pipe(Effect.andThen(Effect.die(unreadable))),
            })
          )
        );

        const build = yield* Layer.build(hooks).pipe(Effect.timeout("2 seconds"), Effect.forkChild);
        yield* Deferred.await(reading);
        yield* TestClock.adjust("2 seconds");

        return yield* Fiber.await(build);
      })
    ).pipe(Effect.provide(EventStore.layerSqlite(":memory:")), Effect.provide(TestClock.layer()))
  );

  expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(unreadable);
});

const oneSlot = Effect.gen(function* () {
  const semaphore = yield* Semaphore.make(1);
  const waiting = yield* Deferred.make<SessionId>();
  const canceled = yield* Deferred.make<SessionId>();
  const firstReleased = yield* Deferred.make<void>();
  const secondReleased = yield* Deferred.make<void>();
  let owner: SessionId | null = null;
  let grants = 0;

  const acquire = (id: SessionId) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          if (!(yield* semaphore.takeIfAvailable(1))) {
            yield* restore(
              Deferred.succeed(waiting, id).pipe(Effect.andThen(semaphore.take(1)))
            ).pipe(Effect.onInterrupt(() => Deferred.succeed(canceled, id)));
          }

          owner = id;

          return ++grants;
        }),
        (grant) =>
          Effect.sync(() => {
            owner = null;
          }).pipe(
            Effect.andThen(semaphore.release(1)),
            Effect.andThen(
              Deferred.succeed(grant === 1 ? firstReleased : secondReleased, undefined)
            )
          )
      )
    ).pipe(Effect.asVoid);

  return { acquire, waiting, canceled, firstReleased, secondReleased, owner: () => owner };
});

const slotLifetime = async (stopWaiter: boolean) => {
  const started: Array<string> = [];

  const program = Effect.gen(function* () {
    const slot = yield* oneSlot;
    const firstStarted = yield* Deferred.make<void>();
    const secondStarted = yield* Deferred.make<void>();
    const store = yield* EventStore;

    const hooks = workingAttemptsLayer({
      runtime: {
        prepare: () =>
          Effect.succeed({
            attempts: [],
            newLeadSessionId: null,
            claimProbe: null,
            recordedChecks: [],
          }),
        afterCommit: () => Effect.void,
        resumeWorking: () => Effect.void,
      },
      acquireWorker: slot.acquire,
      startWorker: (attempt) =>
        Effect.sync(() => started.push(attempt.taskId)).pipe(
          Effect.andThen(
            Deferred.succeed(attempt.taskId === A ? firstStarted : secondStarted, undefined)
          ),
          Effect.asVoid
        ),
      resumeWorker: () => Effect.void,
      failed: () => Effect.void,
    });

    const runtimeLayer = hooks.pipe(Layer.provide(Layer.succeed(EventStore)(store)));
    const built = yield* Layer.build(runtimeLayer);
    const runtime = yield* ConstellationRuntime.pipe(Effect.provide(built));

    const commit = Effect.fnUntraced(function* (
      id: string,
      command: import("@polaris/protocol").ConstellationCommand,
      context: import("../engine/constellation.inputs.ts").ConstellationContext = ctx()
    ) {
      const result = yield* store.commit({
        commandId: CommandId.make(id),
        decide: (model) => {
          const decision = decideConstellation(model.constellations.get(CID), command, context);

          return decision.rejection === null
            ? Effect.succeed(decision.events)
            : Effect.fail(decision.rejection);
        },
      });

      if (Predicate.isTagged(result, "Committed"))
        yield* runtime.afterCommit({ kind: "user" }, command, result.envelopes);
    });

    yield* commit(
      "plan",
      C.Plan.make({
        constellationId: CID,
        start: {
          name: "slots",
          workspaceId: WS,
          leadSessionId: LEAD,
          settings: new ConstellationSettings({}),
        },
        operations: [task(A), task(B)].map((t) => PlanOperation.cases.Add.make({ task: t })),
      })
    );
    const a = draft(A, "a", SessionId.make("worker-a"));
    const b = draft(B, "b", SessionId.make("worker-b"));

    const dispatch = (attempt: typeof a) =>
      commit(
        `dispatch-${attempt.taskId}`,
        C.Dispatch.make({
          constellationId: CID,
          tasks: [
            {
              taskId: attempt.taskId,
              worker: WorkerPlacement.cases.Existing.make({ sessionId: attempt.sessionId }),
            },
          ],
        }),
        ctx({ attempts: [attempt] })
      );

    yield* dispatch(a);
    yield* Deferred.await(firstStarted);
    yield* dispatch(b);
    expect(yield* Deferred.await(slot.waiting)).toBe(b.sessionId);
    expect(started).toEqual([A]);
    expect(slot.owner()).toBe(a.sessionId);

    if (stopWaiter) {
      yield* store.commit({
        commandId: null,
        decide: (model) => {
          const decision = decideConstellationJournal(
            model.constellations.get(CID)!,
            { type: "settle", attemptId: b.id, outcome: "lost", reason: "stopped waiting" },
            ctx()
          );

          return decision.rejection === null
            ? Effect.succeed(decision.events)
            : Effect.fail(decision.rejection);
        },
      });
      expect(yield* Deferred.await(slot.canceled)).toBe(b.sessionId);
    }

    yield* commit(
      "claim",
      C.WorkerClaim.make({ constellationId: CID, attemptId: a.id, claim: report() }),
      ctx({
        binding: { kind: "session", sessionId: a.sessionId },
        claimProbe: { dirtyPaths: [], branch: a.branch, head: "head" },
      })
    );

    if (stopWaiter) {
      yield* Deferred.await(slot.firstReleased);
      expect(slot.owner()).toBeNull();
      expect(started).toEqual([A]);

      return;
    }

    yield* Deferred.await(secondStarted);
    expect(started).toEqual([A, B]);
    expect(slot.owner()).toBe(b.sessionId);
    yield* store.commit({
      commandId: null,
      decide: (model) => {
        const record = model.constellations.get(CID)!;

        const decision = decideConstellationJournal(
          record,
          { type: "settle", attemptId: b.id, outcome: "failed", reason: "Harness failed" },
          ctx()
        );

        return decision.rejection === null
          ? Effect.succeed(decision.events)
          : Effect.fail(decision.rejection);
      },
    });
    yield* Deferred.await(slot.secondReleased);
    expect(slot.owner()).toBeNull();
  });

  await Effect.runPromise(
    Effect.scoped(program).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
};

test("Claim releases its working slot so the FIFO waiter can start", () => slotLifetime(false));

test("stopping a queued Attempt cancels its slot wait and prevents startup", () =>
  slotLifetime(true));

test("resumeWorking reacquires an existing assignment once without starting a first Turn", async () => {
  let held = 0;
  let admissions = 0;
  const resumed = Deferred.makeUnsafe<void>();
  let started = 0;
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* EventStore;

        const plan = decideConstellation(
          undefined,
          C.Plan.make({
            constellationId: CID,
            start: {
              name: "recovered",
              workspaceId: WS,
              leadSessionId: LEAD,
              settings: ConstellationSettings.make({}),
            },
            operations: [PlanOperation.cases.Add.make({ task: task(A) })],
          }),
          ctx()
        );

        yield* store.commit({ commandId: null, decide: () => Effect.succeed(plan.events) });

        const dispatched = decideConstellation(
          (yield* store.model).constellations.get(CID),
          C.Dispatch.make({ constellationId: CID }),
          ctx({ attempts: [draft(A)] })
        );

        yield* store.commit({ commandId: null, decide: () => Effect.succeed(dispatched.events) });

        const built = yield* Layer.build(
          workingAttemptsLayer({
            runtime: {
              prepare: () =>
                Effect.succeed({
                  attempts: [],
                  newLeadSessionId: null,
                  claimProbe: null,
                  recordedChecks: [],
                }),
              afterCommit: () => Effect.void,
              resumeWorking: () => Effect.void,
            },
            acquireWorker: () => {
              admissions++;

              return Effect.acquireRelease(
                Effect.sync(() => {
                  held++;
                }),
                () =>
                  Effect.sync(() => {
                    held--;
                  })
              );
            },
            startWorker: () =>
              Effect.sync(() => {
                started++;
              }),
            resumeWorker: () => Deferred.succeed(resumed, undefined).pipe(Effect.asVoid),
            failed: () => Effect.void,
          }).pipe(Layer.provide(Layer.succeed(EventStore)(store)))
        );

        const runtime = yield* ConstellationRuntime.pipe(Effect.provide(built));
        expect(held).toBe(0);
        yield* runtime.resumeWorking();
        yield* runtime.resumeWorking();
        // Each resume registers its admission before returning, so a second resume would show here.
        expect(admissions).toBe(1);
        yield* Deferred.await(resumed);
        expect(held).toBe(1);
        expect(started).toBe(0);
      })
    ).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
  expect(held).toBe(0);
});

const CID2 = ConstellationId.make("c2");

test("Complete releases a still-working worker's slot so another Constellation's waiter starts", async () => {
  const started: Array<string> = [];

  const program = Effect.gen(function* () {
    // One Host slot: the first Constellation's worker holds it, the second's waits.
    const slot = yield* oneSlot;
    const firstStarted = yield* Deferred.make<void>();
    const secondStarted = yield* Deferred.make<void>();
    const store = yield* EventStore;

    const built = yield* Layer.build(
      workingAttemptsLayer({
        runtime: {
          prepare: () =>
            Effect.succeed({
              attempts: [],
              newLeadSessionId: null,
              claimProbe: null,
              recordedChecks: [],
            }),
          afterCommit: () => Effect.void,
          resumeWorking: () => Effect.void,
        },
        acquireWorker: slot.acquire,
        startWorker: (attempt) =>
          Effect.sync(() => started.push(attempt.sessionId)).pipe(
            Effect.andThen(
              Deferred.succeed(
                attempt.sessionId === "worker-one" ? firstStarted : secondStarted,
                undefined
              )
            ),
            Effect.asVoid
          ),
        resumeWorker: () => Effect.void,
        failed: () => Effect.void,
      }).pipe(Layer.provide(Layer.succeed(EventStore)(store)))
    );

    const runtime = yield* ConstellationRuntime.pipe(Effect.provide(built));

    const commit = Effect.fnUntraced(function* (
      id: ConstellationId,
      command: import("@polaris/protocol").ConstellationCommand,
      context: import("../engine/constellation.inputs.ts").ConstellationContext = ctx()
    ) {
      const result = yield* store.commit({
        commandId: CommandId.make(`${id}:${command._tag}`),
        decide: (model) => {
          const decision = decideConstellation(model.constellations.get(id), command, context);

          return decision.rejection === null
            ? Effect.succeed(decision.events)
            : Effect.fail(decision.rejection);
        },
      });

      if (Predicate.isTagged(result, "Committed"))
        yield* runtime.afterCommit({ kind: "user" }, command, result.envelopes);
    });

    for (const [id, worker] of [
      [CID, "worker-one"],
      [CID2, "worker-two"],
    ] as const) {
      yield* commit(
        id,
        C.Plan.make({
          constellationId: id,
          start: {
            name: id,
            workspaceId: WS,
            leadSessionId: LEAD,
            settings: ConstellationSettings.make({}),
          },
          operations: [PlanOperation.cases.Add.make({ task: task(A) })],
        })
      );
      yield* commit(
        id,
        C.Dispatch.make({ constellationId: id }),
        ctx({ attempts: [draft(A, `${id}-a`, SessionId.make(worker))] })
      );

      if (id === CID) yield* Deferred.await(firstStarted);
    }

    expect(yield* Deferred.await(slot.waiting)).toBe(SessionId.make("worker-two"));
    expect(started).toEqual(["worker-one"]);

    // The first worker's Attempt is still working when its Constellation ends.
    yield* commit(
      CID,
      C.SetState.make({
        constellationId: CID,
        action: SetConstellationStateAction.cases.Complete.make({}),
      })
    );
    yield* Deferred.await(secondStarted);
    expect(started).toEqual(["worker-one", "worker-two"]);
    expect(slot.owner()).toBe(SessionId.make("worker-two"));
  });

  await Effect.runPromise(
    Effect.scoped(program).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
});

test.each(["archived worker session", "completed Constellation"] as const)(
  "after a restart, a working Attempt of an %s takes no slot",
  async (ended) => {
    let admissions = 0;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* EventStore;
          const worker = SessionId.make("worker");

          const decide = (
            command: import("@polaris/protocol").ConstellationCommand,
            context: import("../engine/constellation.inputs.ts").ConstellationContext = ctx()
          ) =>
            store.commit({
              commandId: null,
              decide: (model) =>
                Effect.succeed(
                  decideConstellation(model.constellations.get(CID), command, context).events
                ),
            });

          yield* decide(
            C.Plan.make({
              constellationId: CID,
              start: {
                name: "ended",
                workspaceId: WS,
                leadSessionId: LEAD,
                settings: ConstellationSettings.make({}),
              },
              operations: [PlanOperation.cases.Add.make({ task: task(A) })],
            })
          );
          yield* decide(
            C.Dispatch.make({ constellationId: CID }),
            ctx({ attempts: [draft(A, "a1", worker)] })
          );

          if (ended === "completed Constellation")
            yield* decide(
              C.SetState.make({
                constellationId: CID,
                action: SetConstellationStateAction.cases.Complete.make({}),
              })
            );
          else
            yield* store.commit({
              commandId: null,
              decide: () =>
                Effect.succeed([
                  DomainEvent.cases.SessionCreated.make({ session: archivedSession(worker) }),
                ]),
            });

          const built = yield* Layer.build(
            workingAttemptsLayer({
              runtime: {
                prepare: () =>
                  Effect.succeed({
                    attempts: [],
                    newLeadSessionId: null,
                    claimProbe: null,
                    recordedChecks: [],
                  }),
                afterCommit: () => Effect.void,
                resumeWorking: () => Effect.void,
              },
              acquireWorker: () => {
                admissions++;

                return Effect.void;
              },
              startWorker: () => Effect.void,
              resumeWorker: () => Effect.void,
              failed: () => Effect.void,
            }).pipe(Layer.provide(Layer.succeed(EventStore)(store)))
          );

          const runtime = yield* ConstellationRuntime.pipe(Effect.provide(built));
          expect((yield* store.model).constellations.get(CID)?.graph.attempts[0]?.state).toBe(
            "working"
          );
          yield* runtime.resumeWorking();
          expect(admissions).toBe(0);
        })
      ).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
    );
  }
);

const archivedSession = (id: SessionId) =>
  new AgentSession({
    id,
    workspaceId: WS,
    harness: "codex",
    title: id,
    cwd: "/tmp",
    worktreeId: null,
    state: "archived",
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: AT,
    updatedAt: AT,
  });

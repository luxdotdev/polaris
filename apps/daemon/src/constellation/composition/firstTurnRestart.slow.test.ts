import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  CommandId,
  DomainEvent,
  Attempt,
  Constellation,
  HostId,
  RemoteWorkerAssignment,
  SetConstellationStateAction,
  type SessionId,
  TurnId,
  WorktreeSetupRun,
} from "@polaris/protocol";
import { Deferred, Effect, Layer, Struct } from "effect";
import { A, AT, C, CID } from "../../engine/constellation.testing.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { restartForRetry } from "../../mcp/sendback.restart.testing.ts";
import { sendbackWorld } from "../../mcp/sendback.testing.ts";
import { recordSendbackTrace } from "../../mcp/sendback.trace.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { session, setup, signal, wait } from "../delivery/testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { compositionOn, compositionResources, observeResume } from "./composition.testing.ts";
import { sendBack } from "./sendback.testing.ts";
import { startPendingAttempt } from "./workers.ts";
import { Constellations } from "../service.ts";
import { RemoteAssignments } from "../transfers/assignments.ts";

const setupCard = (sessionId: SessionId, status: "running" | "completed") =>
  DomainEvent.cases.SessionSetupChanged.make({
    sessionId,
    setup: new WorktreeSetupRun({
      id: "dispatch:setup:1",
      constellationId: CID,
      taskId: A,
      command: "bun install",
      cwd: "/tmp",
      status,
      output: "",
      exitCode: status === "completed" ? 0 : null,
      startedAt: AT,
      endedAt: status === "completed" ? AT : null,
    }),
  });

const firstId = (attempt: Attempt) => TurnId.make(`${attempt.id}:start`);

const withRoot = async (run: (root: string, file: string) => Promise<void>) => {
  const root = newTempDir("polaris-first-turn-", { short: true });

  try {
    await run(root, join(root, "state.sqlite"));
  } finally {
    removeTempDir(root);
  }
};

const setLifecycle = Effect.fnUntraced(function* (
  action: SetConstellationStateAction,
  label = "first"
) {
  return yield* (yield* Constellations).command(
    { kind: "user" },
    CommandId.make(`restart-pause-${label}-${action._tag}`),
    C.SetState.make({ constellationId: CID, action })
  );
});

const pause = setLifecycle(SetConstellationStateAction.cases.Pause.make({}));

const resumeGraph = setLifecycle(SetConstellationStateAction.cases.Resume.make({}));

const seedWithSetup = (file: string, started: boolean, paused = false) =>
  sendbackWorld(file, false).run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const { graph } = (yield* store.model).constellations.get(CID)!;
      const attempt = graph.attempts[0]!;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            setupCard(attempt.sessionId, "running"),
            setupCard(attempt.sessionId, "completed"),
          ]),
      });

      if (started) yield* startPendingAttempt(graph, attempt);

      if (paused) yield* pause;

      const model = yield* store.model;
      expect(model.sessions.get(attempt.sessionId)!.turns.map((turn) => turn.id)).toEqual(
        started ? [firstId(attempt)] : []
      );

      return { attempt, cut: model.sequence, graph };
    })
  );

const boot = <R, E>(
  root: string,
  attempt: Attempt,
  check: (
    input: ReadonlyArray<{ readonly turnId: TurnId; readonly prompt: string }>
  ) => Effect.Effect<void, E, R>
) =>
  Effect.gen(function* () {
    const driver = makeFakeDriver("codex", {
      onTurn: (input) => [HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt })],
    });

    const resume = yield* observeResume(attempt.id);
    const layer = compositionOn(root, { driver }).pipe(Layer.provide(resume.layer));
    yield* Effect.gen(function* () {
      yield* resume.await;
      yield* check(driver.sessions.flatMap(({ turns }) => turns));
    }).pipe(Effect.provide(layer));
  });

const startsAfter = Effect.fnUntraced(function* (attempt: Attempt, after: number) {
  const store = yield* EventStore;

  const events = yield* store.readEvents({
    sessionId: attempt.sessionId,
    after,
    upTo: (yield* store.model).sequence,
    eventTypes: ["TurnStarted"],
  });

  return events.flatMap(({ event }) =>
    DomainEvent.guards.TurnStarted(event) ? [event.turn.id] : []
  );
});

// ENG-263: the Daemon can stop after setup completes, with or without a first Turn receipt.
for (const started of [false, true])
  test(
    `restart after setup completed ${started ? "and the first Turn started keeps one first Turn" : "and before the first Turn starts that Turn once"}`,
    () =>
      withRoot(async (root, file) => {
        const { attempt, cut } = await seedWithSetup(file, started);
        await Effect.runPromise(
          boot(root, attempt, (inputs) =>
            Effect.gen(function* () {
              const store = yield* EventStore;
              const expected = [firstId(attempt)];
              expect(inputs.map(({ turnId }) => turnId)).toEqual(expected);
              expect(yield* startsAfter(attempt, cut)).toEqual(expected);
              expect(yield* store.hasCommandReceipt(CommandId.make(firstId(attempt)))).toBe(true);

              const model = yield* store.model;
              expect(model.sessions.get(attempt.sessionId)!.turns.map((turn) => turn.id)).toEqual(
                expected
              );
              expect(model.constellations.get(CID)!.recoveries.size).toBe(started ? 1 : 0);
              expect(inputs[0]!.prompt).toContain(
                started ? "The Daemon restarted; continue your Task" : "Build A"
              );
            })
          )
        );
      }),
    60_000
  );

const seedBusy = (file: string, retry: boolean) =>
  sendbackWorld(file, false).run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const model = yield* store.model;
      const initial = model.constellations.get(CID)!.graph.attempts[0]!;

      const prior = newTurn(
        model.sessions.get(initial.sessionId)!.session,
        "Earlier Session work",
        initial.startedAt
      );

      yield* signal(initial.sessionId, { type: "turn.send", turn: prior });
      const attempt = retry ? yield* sendBack() : initial;

      return { attempt, prior: prior.id, cut: (yield* store.model).sequence };
    })
  );

for (const retry of [false, true])
  test(
    `production composition resumes pending ${retry ? "SendBack" : "Initial"} over an interrupted prior Turn`,
    () =>
      withRoot(async (root, file) => {
        const { attempt, prior, cut } = await seedBusy(file, retry);
        await Effect.runPromise(
          boot(root, attempt, (inputs) =>
            Effect.gen(function* () {
              const store = yield* EventStore;
              const model = yield* store.model;
              const graph = model.constellations.get(CID)!;
              expect(inputs.map(({ turnId }) => turnId)).toEqual([firstId(attempt)]);
              expect(yield* startsAfter(attempt, cut)).toEqual([firstId(attempt)]);
              const turns = model.sessions.get(attempt.sessionId)!.turns;
              expect(turns.find(({ id }) => id === prior)?.status).toBe("interrupted");
              expect(graph.recoveries.size).toBe(0);
              expect(yield* store.hasCommandReceipt(CommandId.make(firstId(attempt)))).toBe(true);

              if (retry)
                expect(inputs[0]!.prompt).toContain(
                  "Review feedback from the user:\nFinish the cleanup"
                );
              else
                expect(graph.interruptions.get(attempt.id)).toMatchObject({
                  turnId: prior,
                  eligible: true,
                });
              yield* recordSendbackTrace(`busy-restart-${retry}`);
            })
          )
        );
      }),
    60_000
  );

test(
  "serve commits a fresh worker lease before the recovered startup Turn",
  () =>
    withRoot(async (root, file) => {
      const { attempt } = await seedWithSetup(file, false);
      const turn = await restartForRetry(root, attempt, undefined, true);
      expect(turn.id).toBe(firstId(attempt));
    }),
  60_000
);

const runningDriver = () =>
  makeFakeDriver("codex", {
    onTurn: (input) => [HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt })],
  });

const assertHeld = Effect.fnUntraced(function* (attempt: Attempt, cut: number) {
  const store = yield* EventStore;
  const record = (yield* store.model).constellations.get(CID)!;
  expect(record.graph.state).toBe("paused");
  expect(record.graph.attempts.find(({ id }) => id === attempt.id)?.state).toBe("working");
  expect(record.recoveries.size).toBe(0);
  expect(yield* startsAfter(attempt, cut)).toEqual([]);
  expect(yield* store.hasCommandReceipt(CommandId.make(`${attempt.id}:startup-failed`))).toBe(
    false
  );
});

for (const started of [false, true])
  test(
    `a paused ${started ? "recovery" : "first Turn"} runs once after Resume across Daemon restarts`,
    () =>
      withRoot(async (root, file) => {
        const { attempt, cut } = await seedWithSetup(file, started, true);
        const parked = runningDriver();
        await Effect.runPromise(
          assertHeld(attempt, cut).pipe(Effect.provide(compositionOn(root, { driver: parked })))
        );
        expect(parked.sessions.flatMap(({ turns }) => turns)).toEqual([]);

        await Effect.runPromise(
          Effect.gen(function* () {
            const driver = runningDriver();
            const observed = yield* observeResume(attempt.id);
            const layer = compositionOn(root, { driver }).pipe(Layer.provide(observed.layer));
            yield* Effect.gen(function* () {
              yield* assertHeld(attempt, cut);
              const store = yield* EventStore;
              const last = (yield* store.model).sessions.get(attempt.sessionId)?.turns.at(-1);
              expect(last?.status).toBe(started ? "interrupted" : undefined);
              const { sequence } = yield* resumeGraph;
              yield* observed.await;
              expect(yield* startsAfter(attempt, cut)).toEqual([firstId(attempt)]);
              expect(yield* startsAfter(attempt, sequence!)).toEqual([firstId(attempt)]);
              expect(
                driver.sessions.flatMap(({ turns }) => turns.map(({ turnId }) => turnId))
              ).toEqual([firstId(attempt)]);
              expect((yield* store.model).constellations.get(CID)!.recoveries.size).toBe(
                started ? 1 : 0
              );
            }).pipe(Effect.provide(layer));
          })
        );
      }),
    60_000
  );

test(
  "Pause wins while a pending first Turn waits for a worker slot on the same Daemon",
  () =>
    withRoot(async (root, file) => {
      const { attempt, cut } = await seedWithSetup(file, false);
      await Effect.runPromise(
        Effect.gen(function* () {
          const entered = yield* Deferred.make<void>();
          const grant = yield* Deferred.make<void>();
          const suspended = yield* Deferred.make<void>();

          const resources = compositionResources(() =>
            Effect.acquireRelease(
              Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(grant))),
              () => Deferred.succeed(suspended, undefined)
            )
          );

          const driver = runningDriver();
          const observed = yield* observeResume(attempt.id);

          const layer = compositionOn(root, { driver, resources }).pipe(
            Layer.provide(observed.layer)
          );

          yield* Effect.gen(function* () {
            yield* Deferred.await(entered);
            yield* pause;
            yield* Deferred.succeed(grant, undefined);
            yield* Deferred.await(suspended);
            yield* assertHeld(attempt, cut);
            yield* resumeGraph;
            yield* observed.await;
            expect(yield* startsAfter(attempt, cut)).toEqual([firstId(attempt)]);
          }).pipe(Effect.provide(layer));
        })
      );
    }),
  60_000
);

test(
  "a remote worker Host starts once when its durable paused mirror resumes after restart",
  () =>
    withRoot(async (root) => {
      const workerHost = HostId.make("remote-worker");
      const { graph, attempt: local } = await seedWithSetup(join(root, "owner.sqlite"), false);
      const attempt = Attempt.make(Struct.assign(local, { hostId: workerHost }));

      const mirror = (state: "running" | "paused", revision: number) =>
        RemoteWorkerAssignment.make({
          graph: Constellation.make(Struct.assign(graph, { state, revision, attempts: [attempt] })),
          attemptId: attempt.id,
          repoPath: root,
        });

      const paused = mirror("paused", graph.revision + 1);
      const running = mirror("running", graph.revision + 2);

      const seed = Effect.gen(function* () {
        yield* (yield* EventStore)
          .commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.SessionCreated.make({ session: session(attempt.sessionId) }),
              ]),
          })
          .pipe(Effect.orDie);
      });

      const parked = runningDriver();
      await Effect.runPromise(
        Effect.gen(function* () {
          yield* (yield* RemoteAssignments).set(paused);
          const store = yield* EventStore;
          expect(yield* store.hasCommandReceipt(CommandId.make(firstId(attempt)))).toBe(false);
        }).pipe(Effect.provide(compositionOn(root, { driver: parked, host: workerHost, seed })))
      );
      expect(parked.sessions.flatMap(({ turns }) => turns)).toEqual([]);

      const driver = runningDriver();
      await Effect.runPromise(
        Effect.gen(function* () {
          const assignments = yield* RemoteAssignments;
          yield* assignments.set(paused);
          const store = yield* EventStore;
          expect((yield* store.model).sessions.get(attempt.sessionId)?.turns).toEqual([]);
          yield* assignments.set(running);
          yield* assignments.set(running);
          yield* wait(() =>
            Effect.sync(() => driver.sessions.some(({ turns }) => turns.length > 0))
          );
          expect(driver.sessions.flatMap(({ turns }) => turns.map(({ turnId }) => turnId))).toEqual(
            [firstId(attempt)]
          );
          expect(yield* startsAfter(attempt, 0)).toEqual([firstId(attempt)]);
        }).pipe(Effect.provide(compositionOn(root, { driver, host: workerHost })))
      );
    }),
  60_000
);

const seedOwnerRetry = (file: string, mode: "waiting" | "started" | "repaused") =>
  sendbackWorld(file, false).run(
    Effect.gen(function* () {
      yield* setup();
      yield* pause;
      const attempt = yield* sendBack();
      const store = yield* EventStore;
      const graph = (yield* store.model).constellations.get(CID)!.graph;

      if (mode === "started") yield* startPendingAttempt(graph, attempt);

      if (mode === "repaused") {
        yield* resumeGraph;
        yield* setLifecycle(SetConstellationStateAction.cases.Pause.make({}), "again");
      }

      return { attempt, cut: (yield* store.model).sequence };
    })
  );

test(
  "an owner's SendBack can start during the same pause after a Daemon restart",
  () =>
    withRoot(async (root, file) => {
      const { attempt, cut } = await seedOwnerRetry(file, "waiting");
      await Effect.runPromise(
        boot(root, attempt, (inputs) =>
          Effect.gen(function* () {
            const store = yield* EventStore;
            expect((yield* store.model).constellations.get(CID)!.graph.state).toBe("paused");
            expect(inputs.map(({ turnId }) => turnId)).toEqual([firstId(attempt)]);
            expect(yield* startsAfter(attempt, cut)).toEqual([firstId(attempt)]);
            expect(inputs[0]?.prompt).toContain("Review feedback from the user");
          })
        )
      );
    }),
  60_000
);

for (const mode of ["started", "repaused"] as const)
  test(
    `the owner's SendBack has no ${mode === "started" ? "recovery" : "startup"} exception ${mode === "started" ? "after interruption" : "in a later pause"}`,
    () =>
      withRoot(async (root, file) => {
        const { attempt, cut } = await seedOwnerRetry(file, mode);
        const driver = runningDriver();
        await Effect.runPromise(
          Effect.gen(function* () {
            const observed = yield* observeResume(attempt.id);
            const layer = compositionOn(root, { driver }).pipe(Layer.provide(observed.layer));
            yield* Effect.gen(function* () {
              yield* assertHeld(attempt, cut);

              const { sequence } = yield* setLifecycle(
                SetConstellationStateAction.cases.Resume.make({}),
                "again"
              );

              yield* observed.await;
              expect(yield* startsAfter(attempt, cut)).toEqual([firstId(attempt)]);
              expect(yield* startsAfter(attempt, sequence!)).toEqual([firstId(attempt)]);
              expect(
                driver.sessions.flatMap(({ turns }) => turns.map(({ prompt }) => prompt))[0]
              ).toContain(
                mode === "started"
                  ? "The Daemon restarted; continue your Task"
                  : "Review feedback from the user"
              );
            }).pipe(Effect.provide(layer));
          })
        );
      }),
    60_000
  );

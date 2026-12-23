import { expect, mock, test } from "bun:test";
import {
  DomainEvent,
  ExitCondition,
  HostId,
  type LoopCheckProcess,
  LoopAction,
  type PermissionMode,
} from "@polaris/protocol";
import { Effect, Fiber, Layer, Predicate, Scheduler, Stream } from "effect";
import { C, CID, HOST, LEAD, ctx, draft } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import { commitJournal } from "../delivery/journal.ts";
import { session } from "../delivery/testing.ts";
import { spansOf } from "../../traces/self/testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { LoopChecks, type LoopCheckService } from "./check.ts";
import { acceptOf, claimOf, dispatchOf, F, firstRound, L, mapFix } from "./loop.testing.ts";
import { loopOf, roundBasis } from "./model.ts";
import { type LoopCommandResult, type LoopProcessHost } from "./process.ts";
import { LoopRunner, loopRunnerLayer, type LoopRunnerService } from "./runner.ts";

const COMMAND = "lint source";

const PASSED: LoopCommandResult = { exitCode: 0, output: "", reason: null };

const FAILED: LoopCommandResult = { exitCode: 1, output: "31 errors", reason: null };

const EARLIER: LoopCheckProcess = { pid: 41, pgid: 41, started: "earlier", boot: "boot" };

const commandRuns = (...results: ReadonlyArray<LoopCommandResult | Promise<LoopCommandResult>>) => {
  const starts: string[] = [];
  const stops: number[] = [];
  const live = new Map<number, string>();
  const released = Promise.withResolvers<void>();

  const state: LoopProcessHost["state"] = (pid) => {
    const started = live.get(pid);

    return started === undefined ? { kind: "gone" } : { kind: "alive", started };
  };

  const start: NonNullable<LoopCheckService["start"]> = (input) => {
    const index = starts.push(input.command) - 1;
    const pid = 100 + index;
    const started = `start-${pid}`;
    const result = Promise.withResolvers<LoopCommandResult>();

    const finish = (value: LoopCommandResult) => {
      live.delete(pid);
      result.resolve(value);
    };

    live.set(pid, started);

    return {
      pid,
      pgid: pid,
      started,
      boot: EARLIER.boot,
      release: async () => {
        released.resolve();
        void Promise.resolve(results[index] ?? PASSED).then(finish);
      },
      result: result.promise,
      stop: async () => {
        stops.push(pid);
        finish({ exitCode: null, reason: "stopped", output: "" });
      },
    };
  };

  return { start, starts, stops, state, released: Effect.promise(() => released.promise) };
};

const processHost = (overrides: Partial<LoopProcessHost> = {}) => {
  const signals: number[] = [];

  const processes: LoopProcessHost = {
    boot: () => EARLIER.boot,
    state: (pid) =>
      pid === EARLIER.pid ? { kind: "alive", started: EARLIER.started } : { kind: "gone" },
    scan: async () => {},
    kill: (pid) => void signals.push(pid),
    killGroup: async (pid) => void signals.push(pid),
    ...overrides,
  };

  return { processes, signals };
};

const world = (patch: Partial<LoopCheckService> = {}, owner = HOST) =>
  loopRunnerLayer.pipe(
    Layer.provide(
      Layer.succeed(LoopChecks)({
        checkout: () => Effect.succeed("/checkout"),
        head: () => Effect.succeed("head"),
        count: () => Effect.succeed(null),
        timeoutMs: 10_000,
        processes: processHost().processes,
        start: commandRuns().start,
        ...patch,
      })
    ),
    Layer.provide(Layer.succeed(ConstellationOwner)(owner))
  );

const storeLayer = EventStore.layerSqlite(":memory:");

/** The Lead's Agent Session in `mode`, and a command Loop whose first Round is complete. */
const seed = Effect.fnUntraced(function* (command: string, mode: PermissionMode) {
  const store = yield* EventStore;
  const { events } = firstRound(ExitCondition.cases.Command.make({ command }));

  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.SessionCreated.make({ session: session(LEAD) }),
        DomainEvent.cases.SessionPermissionModeChanged.make({
          sessionId: LEAD,
          permissionMode: mode,
        }),
        ...events,
      ]),
  });
});

const loop = Effect.gen(function* () {
  return loopOf((yield* (yield* EventStore).model).constellations.get(CID)!.graph, L)!;
});

const listen = Effect.gen(function* () {
  return yield* (yield* EventStore).subscribe({ includeConstellation: true });
});

const committed = (events: Effect.Success<typeof listen>, tag: DomainEvent["_tag"]) =>
  events.pipe(
    Stream.filter(
      (item) => Predicate.isTagged(item, "Event") && Predicate.isTagged(item.envelope.event, tag)
    ),
    Stream.take(1),
    Stream.runCount,
    Effect.tap((count) => Effect.sync(() => expect(count).toBe(1)))
  );

/** Checks that a refresh with no work due doesn't hand off another check to the scheduler. */
const refreshWithoutCheck = Effect.fnUntraced(function* (runner: LoopRunnerService) {
  let scheduled = 0;

  const scheduler = new Scheduler.MixedScheduler("async", (task) => {
    scheduled += 1;
    queueMicrotask(task);

    return () => {};
  });

  yield* runner
    .refresh(CID)
    .pipe(
      Effect.provideService(Scheduler.Scheduler, scheduler),
      Effect.provideService(Scheduler.PreventSchedulerYield, true)
    );
  expect(scheduled).toBe(0);
});

test("a complete Round's command runs once and its reading starts the next Round", async () => {
  const result = Promise.withResolvers<LoopCommandResult>();
  const runs = commandRuns(result.promise);

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "auto");
        const runner = yield* LoopRunner;
        const events = yield* listen;

        yield* runner.refresh(CID);
        yield* runs.released;

        // A refresh while the command is running must not start it again.
        yield* refreshWithoutCheck(runner);
        result.resolve(FAILED);
        yield* committed(events, "LoopChecked");
        const after = yield* loop;
        expect(after.round).toBe(2);
        expect(after.rounds[0]).toMatchObject({
          reading: { command: COMMAND, exitCode: 1, count: 31 },
          met: false,
          after: "C1",
        });
        // Round 2 has no accepted Attempt yet, so nothing is due and nothing runs again.
        yield* refreshWithoutCheck(runner);
        expect(runs.starts).toEqual([COMMAND]);
      }).pipe(Effect.provide(world({ start: runs.start }).pipe(Layer.provideMerge(storeLayer))))
    )
  );
});

test("a check that runs is traced, and a refresh with nothing due is not", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed(COMMAND, "auto");

      // Closing the runner's Layer ends the check's fiber, and so its span.
      const checked = yield* spansOf(
        Effect.gen(function* () {
          const events = yield* listen;
          yield* (yield* LoopRunner).refresh(CID);
          yield* committed(events, "LoopChecked");
        }).pipe(Effect.scoped, Effect.provide(world()))
      );

      expect(checked.map((span) => span.name)).toContain("Constellation.checkLoop");

      const idle = yield* Effect.gen(function* () {
        return yield* spansOf((yield* LoopRunner).refresh(CID));
      }).pipe(Effect.provide(world()));

      expect(idle).toEqual([]);
    }).pipe(Effect.provide(storeLayer))
  );
});

test("a supervised Lead's Loop stops unchecked instead of running its command", async () => {
  const runs = commandRuns();
  const checkout = mock(() => Effect.succeed("/checkout"));

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "supervised");
        const events = yield* listen;

        yield* (yield* LoopRunner).refresh(CID);
        yield* committed(events, "LoopChecked");

        expect(yield* loop).toMatchObject({
          status: "unchecked",
          rounds: [{ reading: { exitCode: null } }],
        });
        expect(checkout).not.toHaveBeenCalled();
        expect(runs.starts).toEqual([]);
      }).pipe(
        Effect.provide(world({ checkout, start: runs.start }).pipe(Layer.provideMerge(storeLayer)))
      )
    )
  );
});

test("another Host's Loop is never checked here", async () => {
  const runs = commandRuns();
  let checkouts = 0;

  const checkout = () =>
    Effect.sync(() => {
      checkouts += 1;

      return "/checkout";
    });

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "auto");
        yield* refreshWithoutCheck(yield* LoopRunner);

        expect(checkouts).toBe(0);
        expect(runs.starts).toEqual([]);
        expect((yield* loop).rounds[0]?.reading).toBeNull();
      }).pipe(
        Effect.provide(
          world({ checkout, start: runs.start }, HostId.make("elsewhere")).pipe(
            Layer.provideMerge(storeLayer)
          )
        )
      )
    )
  );
});

/** Decides `command` on the store's own record and commits what it decided. */
const apply = Effect.fnUntraced(function* (...[command, context]: Parameters<typeof decide>) {
  const store = yield* EventStore;
  const decision = decide(command, context, (yield* store.model).constellations.get(CID));

  yield* store.commit({ commandId: null, decide: () => Effect.succeed(decision.events) });

  return (yield* store.model).constellations.get(CID)!.graph;
});

const decide = (
  command: Parameters<typeof decideConstellation>[1],
  context: Parameters<typeof decideConstellation>[2],
  record?: Parameters<typeof decideConstellation>[0]
) => {
  const decision = decideConstellation(record, command, context);

  if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));

  return decision;
};

const end = apply(
  C.Loop.make({
    constellationId: CID,
    taskId: L,
    action: LoopAction.cases.End.make({ reason: "Enough." }),
  }),
  ctx()
);

const recheck = C.Loop.make({
  constellationId: CID,
  taskId: L,
  action: LoopAction.cases.Recheck.make({}),
});

test("a fix Task accepted while the command runs: that run is discarded and the Round is read again", async () => {
  const first = Promise.withResolvers<LoopCommandResult>();
  const runs = commandRuns(first.promise, { exitCode: 0, output: "2 warnings", reason: null });

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "auto");
        const runner = yield* LoopRunner;
        const events = yield* listen;

        yield* runner.refresh(CID);
        yield* runs.released;

        const fix = draft(F, "loop-fix", LEAD);
        yield* apply(mapFix, ctx());
        yield* apply(...dispatchOf(fix));
        const claimed = yield* apply(...claimOf(fix));
        yield* apply(...acceptOf(fix, claimed.attempts.find((a) => a.id === fix.id)!.revision));
        yield* refreshWithoutCheck(runner);
        first.resolve(PASSED);
        yield* committed(events, "LoopChecked");

        expect(yield* loop).toMatchObject({
          status: "exited",
          rounds: [{ reading: { exitCode: 0, summary: "2 warnings" } }],
        });
        expect(runs.starts).toEqual([COMMAND, COMMAND]);
      }).pipe(Effect.provide(world({ start: runs.start }).pipe(Layer.provideMerge(storeLayer))))
    )
  );
});

test("the Lead leaves auto while the checkout is prepared: the command never runs", async () => {
  const runs = commandRuns();
  const preparing = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<string>();

  const checkout = () =>
    Effect.promise(() => {
      preparing.resolve();

      return prepared.promise;
    });

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "auto");
        const store = yield* EventStore;
        const events = yield* listen;

        yield* (yield* LoopRunner).refresh(CID);
        yield* Effect.promise(() => preparing.promise);
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionPermissionModeChanged.make({
                sessionId: LEAD,
                permissionMode: "supervised",
              }),
            ]),
        });
        prepared.resolve("/checkout");
        yield* committed(events, "LoopChecked");

        expect(yield* loop).toMatchObject({
          status: "unchecked",
          rounds: [
            {
              reading: {
                exitCode: null,
                summary: "the lead's permission mode is supervised; it runs in auto or full-access",
              },
            },
          ],
        });
        expect(runs.starts).toEqual([]);
      }).pipe(
        Effect.provide(world({ checkout, start: runs.start }).pipe(Layer.provideMerge(storeLayer)))
      )
    )
  );
});

/** What the earlier Daemon recorded of its run, and its process if it spawned one. */
const recorded = Effect.fnUntraced(function* (process: LoopCheckProcess | null) {
  const graph = (yield* (yield* EventStore).model).constellations.get(CID)!.graph;
  const run = { taskId: L, round: 1, runId: "left-behind" };

  yield* commitJournal(CID, {
    type: "loopCheckStarted",
    taskId: L,
    round: 1,
    run: { id: run.runId, basis: { attempts: roundBasis(graph, loopOf(graph, L)!), head: "head" } },
    replaces: null,
  }).pipe(Effect.provideService(ConstellationOwner, HOST));

  if (process !== null)
    yield* commitJournal(CID, { type: "loopCheckSpawned", ...run, process }).pipe(
      Effect.provideService(ConstellationOwner, HOST)
    );
});

const history = Effect.gen(function* () {
  const store = yield* EventStore;

  return yield* store.readConstellationEvents({
    constellationId: CID,
    after: 0,
    upTo: (yield* store.model).sequence,
  });
});

const settlements = history.pipe(
  Effect.map((events) =>
    events.flatMap(({ event }) =>
      Predicate.isTagged(event, "LoopCheckSettled") ? [event.outcome] : []
    )
  )
);

test("a run an earlier Daemon left behind is killed before the unread Round is checked again", async () => {
  const killing = Promise.withResolvers<number>();
  const killed = Promise.withResolvers<void>();
  const steps: string[] = [];
  const runs = commandRuns(FAILED);

  const { processes } = processHost({
    killGroup: async (pid) => {
      killing.resolve(pid);
      await killed.promise;
      steps.push("earlier run ended");
    },
  });

  const start: NonNullable<LoopCheckService["start"]> = (input) => {
    steps.push("replacement spawned");

    return runs.start(input);
  };

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "auto");
        yield* recorded(EARLIER);
        const events = yield* listen;

        yield* (yield* LoopRunner).refresh(CID);

        const first = yield* Effect.raceFirst(
          Effect.promise(() => killing.promise),
          runs.released.pipe(Effect.as("replacement released"))
        );

        expect(first).toBe(EARLIER.pid);
        expect((yield* loop).rounds[0]?.run?.id).toBe("left-behind");
        expect(steps).toEqual([]);
        killed.resolve();
        yield* committed(events, "LoopChecked");

        expect(steps).toEqual(["earlier run ended", "replacement spawned"]);
        expect((yield* loop).rounds[0]).toMatchObject({ reading: { exitCode: 1 }, run: null });
      }).pipe(Effect.provide(world({ processes, start }).pipe(Layer.provideMerge(storeLayer))))
    )
  );
});

test.each([
  ["its process", { state: () => ({ kind: "unreadable" }) }],
  ["this boot", { boot: () => null }],
] satisfies ReadonlyArray<[string, Partial<LoopProcessHost>]>)(
  "a restart that can't read %s neither kills the earlier run nor runs beside it",
  async (_, unreadable) => {
    const runs = commandRuns();
    const { processes, signals } = processHost(unreadable);

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* seed(COMMAND, "auto");
          yield* recorded(EARLIER);
          const events = yield* listen;

          yield* (yield* LoopRunner).refresh(CID);
          yield* committed(events, "LoopChecked");

          expect(yield* loop).toMatchObject({
            status: "unchecked",
            rounds: [
              {
                run: { id: "left-behind", process: EARLIER },
                reading: {
                  exitCode: null,
                  summary: "an earlier run of it could not be confirmed ended",
                },
              },
            ],
          });
          expect(yield* settlements).toEqual([]);
          expect(signals).toEqual([]);
          expect(runs.starts).toEqual([]);
        }).pipe(
          Effect.provide(
            world({ processes, start: runs.start }).pipe(Layer.provideMerge(storeLayer))
          )
        )
      )
    );
  }
);

/** A reading is published before the check releases its in-flight guard; observe the writer. */
const observeCheck = (checkedBy: (fiber: Fiber.Fiber<unknown, unknown>) => void) =>
  Layer.effect(
    EventStore,
    Effect.map(EventStore, (store) =>
      EventStore.of({
        ...store,
        commit: (options) =>
          Effect.withFiber((fiber) =>
            store.commit(options).pipe(
              Effect.tap((result) =>
                Effect.sync(() => {
                  if (
                    Predicate.isTagged(result, "Committed") &&
                    result.envelopes.some(({ event }) => Predicate.isTagged(event, "LoopChecked"))
                  )
                    checkedBy(fiber);
                })
              )
            )
          ),
      })
    )
  );

const recheckRefusal = Effect.gen(function* () {
  const record = (yield* (yield* EventStore).model).constellations.get(CID);

  return decideConstellation(record, recheck, ctx()).rejection?.findings[0]?.code ?? null;
});

test("an earlier run that can't be read stays recorded: a recheck waits, and a later refresh settles it", async () => {
  const runs = commandRuns();
  const host = processHost();
  const writer = Promise.withResolvers<Fiber.Fiber<unknown, unknown>>();
  let readable = false;

  const processes: LoopProcessHost = {
    ...host.processes,
    state: (pid) => (readable ? host.processes.state(pid) : { kind: "unreadable" }),
  };

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "auto");
        yield* recorded(EARLIER);
        const runner = yield* LoopRunner;

        yield* runner.refresh(CID);
        yield* Fiber.await(yield* Effect.promise(() => writer.promise));

        expect((yield* loop).rounds[0]?.run?.id).toBe("left-behind");
        expect(yield* recheckRefusal).toBe("E-LOOP-RUN");
        yield* runner.refresh(CID);
        expect((yield* loop).rounds[0]?.run?.id).toBe("left-behind");
        expect(yield* settlements).toEqual([]);
        expect(host.signals).toEqual([]);
        expect(runs.starts).toEqual([]);

        // The Host's processes read again: this refresh ends the run and settles it.
        readable = true;
        yield* runner.refresh(CID);
        expect((yield* loop).rounds[0]?.run).toBeNull();
        expect(yield* settlements).toEqual(["ended"]);
        expect(host.signals).toEqual([EARLIER.pid]);
        expect(yield* recheckRefusal).toBeNull();

        const events = yield* listen;
        yield* apply(recheck, ctx());
        yield* runner.refresh(CID);
        yield* committed(events, "LoopChecked");
        expect((yield* loop).status).toBe("exited");
        expect(runs.starts).toEqual([COMMAND]);
      }).pipe(
        Effect.provide(
          world({ processes, start: runs.start }).pipe(
            Layer.provide(observeCheck(writer.resolve)),
            Layer.provideMerge(storeLayer)
          )
        )
      )
    )
  );
});

test("a check that timed out leaves no run recorded: its process was ended, and a recheck may run", async () => {
  const ended = Promise.withResolvers<LoopCommandResult>();
  const runs = commandRuns(ended.promise);

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "auto");
        const events = yield* listen;

        yield* (yield* LoopRunner).refresh(CID);
        yield* runs.released;
        expect((yield* loop).rounds[0]?.run?.process).toMatchObject({ pid: 100 });
        expect(yield* settlements).toEqual([]);

        // The process boundary reports timeout only once it has ended the process.
        ended.resolve({ exitCode: null, reason: "it timed out", output: "" });
        yield* committed(events, "LoopChecked");

        expect(yield* loop).toMatchObject({
          status: "unchecked",
          rounds: [{ reading: { exitCode: null, summary: "it timed out" }, run: null }],
        });
        expect(yield* settlements).toEqual(["ended"]);
        expect(yield* recheckRefusal).toBeNull();
      }).pipe(Effect.provide(world({ start: runs.start }).pipe(Layer.provideMerge(storeLayer))))
    )
  );
});

test("a run recorded with nothing spawned is replaced after a restart, and the Round is read", async () => {
  const runs = commandRuns(FAILED);
  const { processes, signals } = processHost();

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "auto");
        yield* recorded(null);
        const events = yield* listen;

        yield* (yield* LoopRunner).refresh(CID);
        yield* committed(events, "LoopChecked");

        const starts = (yield* history).flatMap(({ event }) =>
          Predicate.isTagged(event, "LoopCheckStarted") ? [event.replaces] : []
        );

        expect(starts).toEqual([null, "left-behind"]);
        expect(yield* loop).toMatchObject({
          round: 2,
          rounds: [{ reading: { exitCode: 1 }, run: null }, { reading: null }],
        });
        expect(signals).toEqual([]);
        expect(runs.starts).toEqual([COMMAND]);
      }).pipe(
        Effect.provide(world({ processes, start: runs.start }).pipe(Layer.provideMerge(storeLayer)))
      )
    )
  );
});

test.each([
  ["its Loop ended", end],
  ["a fix Task was mapped into its Round", apply(mapFix, ctx())],
])("a restart settles a run recorded before %s, though no check is due", async (_, then) => {
  const runs = commandRuns();
  const { processes, signals } = processHost();

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "auto");
        yield* recorded(EARLIER);
        yield* then;

        // Sweeping a run no check can replace finishes in refresh itself.
        yield* (yield* LoopRunner).refresh(CID);

        expect(signals).toEqual([EARLIER.pid]);
        expect(yield* settlements).toEqual(["ended"]);
        expect((yield* loop).rounds[0]).toMatchObject({ run: null, reading: null });
        expect(runs.starts).toEqual([]);
      }).pipe(
        Effect.provide(world({ processes, start: runs.start }).pipe(Layer.provideMerge(storeLayer)))
      )
    )
  );
});

test("a Loop ended while its check runs: the run finishes unread and is settled", async () => {
  const result = Promise.withResolvers<LoopCommandResult>();
  const runs = commandRuns(result.promise);
  const { processes, signals } = processHost({ state: runs.state });

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(COMMAND, "auto");
        const runner = yield* LoopRunner;
        const events = yield* listen;

        yield* runner.refresh(CID);
        yield* runs.released;
        yield* end;
        // This Daemon's own check still runs: its run is not swept from under it.
        yield* runner.refresh(CID);
        expect((yield* loop).rounds[0]?.run?.process).toMatchObject({ pid: 100 });
        expect(signals).toEqual([]);
        expect(runs.stops).toEqual([]);

        result.resolve(PASSED);
        yield* committed(events, "LoopCheckSettled");

        expect(yield* loop).toMatchObject({
          status: "ended",
          rounds: [{ reading: null, run: null }],
        });
        expect(yield* settlements).toEqual(["orphaned"]);
        expect(runs.starts).toEqual([COMMAND]);
      }).pipe(
        Effect.provide(world({ processes, start: runs.start }).pipe(Layer.provideMerge(storeLayer)))
      )
    )
  );
});

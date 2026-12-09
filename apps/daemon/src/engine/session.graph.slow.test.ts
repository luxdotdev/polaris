/**
 * Model-based tests generated from the session machine: `xstate/graph` walks
 * the test model (session.testing.ts) and every path it finds is replayed
 * against the real Engine with the fake Harness. After every step the Engine's
 * observed session (Session State, Turn in flight, last Turn status, pending
 * approvals, whether a Harness runs) must equal the model's; at the end of
 * each path, every command the machine refuses there must be refused by the
 * Engine with the same reason.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ApprovalDecision,
  AttemptId,
  Command,
  CommandRejected,
  RequestId,
  SessionId,
  TurnTrigger,
  SessionPlacement,
  TurnId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Clock, type Context, Duration, Effect, Exit, Layer, Scope } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import type { ServiceError } from "../services.ts";
import { EventStore } from "../store/EventStore.ts";
import { workingTurn } from "../store/model.ts";
import { nativeWorkerFixture } from "./session.native.testing.ts";
import { decideSession } from "./session.ts";
import { Engine } from "./Engine.ts";
import {
  attachRequest,
  grantRequest,
  COMMAND_STEPS,
  channelOf,
  initialSnapshot,
  type ModelOptions,
  type ModelSnapshot,
  type Observed,
  observe,
  observeModel,
  pathsFor,
  AT,
  BACKGROUND_COMMAND,
  REJECTED_RESET_HINTS,
  resetHintOf,
  SESSION,
  type Step,
  stepModel,
} from "./session.testing.ts";
import {
  cid,
  engineLayer,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const PARENT = SessionId.make("s-parent");

/** Long enough that an answered interrupt always lands first, short enough to wait out. */
const INTERRUPT_GRACE = Duration.millis(250);

type Env = Engine | EventStore;

/** Use the model's wall time without freezing the Engine's timers. */
const replayClock = (live: Clock.Clock): Clock.Clock => {
  const millis = Date.parse(AT);
  const nanos = BigInt(millis) * 1_000_000n;

  return {
    currentTimeMillisUnsafe: () => millis,
    currentTimeMillis: Effect.succeed(millis),
    currentTimeNanosUnsafe: () => nanos,
    currentTimeNanos: Effect.succeed(nanos),
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) => live.sleep(duration),
  };
};

/** Replays `steps` against a fresh Engine, checking it against the model after each. */
const replay = (options: ModelOptions, steps: ReadonlyArray<Step>) =>
  Effect.gen(function* () {
    /** The Turn the fake Harness ends when it is next interrupted; null leaves the interrupt unanswered. */
    let confirms: TurnId | null = null;
    /** Whether the fake Harness runs on a server that closing its session doesn't stop. */
    let shared = false;

    const driver = makeFakeDriver(options.harness, {
      liveCoAttach: options.liveCoAttach,
      switchModel: options.switchModel,
      follow: !options.liveCoAttach,
      sharedServer: () => shared,
      onInterrupt: () => {
        const turnId = confirms;
        confirms = null;

        return turnId === null
          ? []
          : [HarnessEvent.TurnEnded({ turnId, status: "interrupted", error: null })];
      },
    });

    let beforeNextCommit: Effect.Effect<void, ServiceError> | null = null;

    const clock = replayClock(yield* Clock.Clock);

    const layer = engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [driver],
      interruptGrace: INTERRUPT_GRACE,
      wrapStore: (store) => ({
        ...store,
        commit: (input) => {
          const first = beforeNextCommit;
          beforeNextCommit = null;

          return first === null
            ? store.commit(input)
            : first.pipe(Effect.andThen(store.commit(input)));
        },
      }),
    }).pipe(Layer.provide(Layer.succeed(Clock.Clock)(clock)));

    let scope = yield* Scope.make();
    let services: Context.Context<Env> = yield* Layer.buildWithScope(layer, scope);
    const inEngine = <A, E>(effect: Effect.Effect<A, E, Env>) => Effect.provide(effect, services);

    const dispatch = (command: Command) =>
      inEngine(
        Effect.flatMap(Engine, (engine) =>
          engine.dispatch({ commandId: cid("model"), command, deviceLabel: "model" })
        )
      );

    const record = () =>
      inEngine(Effect.map(EventStore, (store) => store)).pipe(
        Effect.flatMap((store) => store.model),
        Effect.map((model) => model.sessions.get(SESSION))
      );

    const harnessLive = (sessionId = SESSION) => {
      const latest = driver.latest(sessionId);

      return latest !== undefined && !latest.closed;
    };

    const observed = () => Effect.map(record(), (r) => observe(r, harnessLive()));

    /** Wait for the Engine to show `expected` (its reactors run after the ack). */
    const settle = (expected: Observed, done: ReadonlyArray<Step>) =>
      Effect.gen(function* () {
        const deadline = Date.now() + 3000;

        while (true) {
          const actual = yield* observed();

          if (Bun.deepEquals(actual, expected)) return;

          if (Date.now() > deadline) {
            return yield* Effect.die(
              new Error(
                `after ${done.map((s) => s.type).join(" → ")}: the Engine shows ${JSON.stringify(actual)}, the machine ${JSON.stringify(expected)}`
              )
            );
          }

          yield* Effect.sleep(2);
        }
      });

    // A Workspace (not a git repository: no checkpoints or Worktrees to fake).
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: tempDir(), name: null }));

    const workspaceId: WorkspaceId = yield* inEngine(
      Effect.flatMap(EventStore, (store) => store.model)
    ).pipe(Effect.map((model) => [...model.workspaces.keys()][0]!));

    const nativeFixture =
      options.nativeWorker === undefined
        ? { before: Effect.void, after: Effect.void }
        : yield* nativeWorkerFixture(
            yield* inEngine(EventStore),
            workspaceId,
            scope,
            options.nativeWorker
          );

    const start = (sessionId: SessionId) =>
      dispatch(
        Command.cases.StartSession.make({
          sessionId,
          workspaceId,
          harness: options.harness,
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "model",
          attachments: [],
        })
      );

    const emit = (snapshot: ModelSnapshot, ...events: ReadonlyArray<HarnessEvent>) => {
      const channel = channelOf(snapshot, options);

      if (channel === "harness") driver.latest(SESSION)!.emit(...events);
      else if (channel === "follower") driver.follow.emit(SESSION, ...events);
      else throw new Error("no channel to the Harness");
    };

    const working = () =>
      Effect.map(record(), (r) => {
        const turn = r && workingTurn(r);

        if (turn === undefined) throw new Error("no Turn in flight");

        return turn.id;
      });

    const firstPending = () =>
      Effect.map(record(), (r) => [...(r?.pending.keys() ?? [])][0] ?? RequestId.make("none"));

    const reportNative = Effect.fnUntraced(function* (snapshot: ModelSnapshot) {
      const worker = options.nativeWorker;

      // Dispatch or Review Stop wins the commit lock after the reporting Harness has checked admission.
      if (worker?.pinned === null) beforeNextCommit = nativeFixture.before;
      else yield* nativeFixture.before;
      emit(
        snapshot,
        HarnessEvent.TurnStarted({
          turnId: TurnId.make(`auto${snapshot.counter}`),
          prompt: null,
          trigger: TurnTrigger.cases.BackgroundTasksReported.make({
            tasks: [{ id: "sub1", kind: "subagent" }],
          }),
        })
      );

      if (
        worker &&
        (worker.pinned === null || (worker.owner !== null && worker.owner !== worker.pinned))
      )
        yield* waitUntil(() => driver.latest(SESSION)!.interrupts === 1);
    });

    const drive = (snapshot: ModelSnapshot, step: Step) =>
      Effect.gen(function* () {
        const n = snapshot.counter;

        switch (step.type) {
          case "start":
            return yield* start(SESSION);
          case "fork": {
            yield* start(PARENT);
            yield* Effect.gen(function* () {
              while (!harnessLive(PARENT)) yield* Effect.sleep(2);
            });

            const parent = yield* inEngine(Effect.flatMap(EventStore, (store) => store.model)).pipe(
              Effect.map((model) => model.sessions.get(PARENT)!)
            );

            const turnId = workingTurn(parent)!.id;
            driver
              .latest(PARENT)!
              .emit(HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }));
            yield* Effect.gen(function* () {
              while (true) {
                const model = yield* inEngine(Effect.flatMap(EventStore, (store) => store.model));

                if (model.sessions.get(PARENT)?.session.state === "idle") return;
                yield* Effect.sleep(2);
              }
            });

            return yield* dispatch(
              Command.cases.ForkSession.make({
                sessionId: SESSION,
                fromSessionId: PARENT,
                fromTurnId: turnId,
                harness: options.harness,
                model: null,
                effort: null,
              })
            );
          }

          case "send":
            return yield* dispatch(
              Command.cases.SendTurn.make({ sessionId: SESSION, prompt: "model", attachments: [] })
            );
          case "continue":
            return yield* dispatch(Command.cases.Continue.make({ sessionId: SESSION }));
          case "retry":
            return yield* dispatch(Command.cases.Retry.make({ sessionId: SESSION }));
          case "interrupt": {
            const turn = yield* Effect.map(record(), (r) => r && workingTurn(r));

            // The fake Harness answers an interrupt by ending the Turn, well inside the grace.
            confirms = snapshot.live && turn !== undefined ? turn.id : null;

            return yield* dispatch(Command.cases.Interrupt.make({ sessionId: SESSION }));
          }

          // The fake Harness says nothing: the Engine ends the Turn when the grace runs out.
          case "interruptUnconfirmed":
            shared = false;

            return yield* dispatch(Command.cases.Interrupt.make({ sessionId: SESSION }));

          // On a shared server the Turn keeps working once the grace runs out, until forced.
          case "interruptForced": {
            shared = true;
            yield* dispatch(Command.cases.Interrupt.make({ sessionId: SESSION }));
            yield* inEngine(
              waitFor(
                (m) => m.sessions.get(SESSION)?.turns.at(-1)?.interruptUnconfirmedAt != null,
                5000,
                "the Stop runs out"
              )
            );

            return yield* dispatch(
              Command.cases.Interrupt.make({ sessionId: SESSION, force: true })
            );
          }

          case "stopBackground": {
            yield* dispatch(
              Command.cases.StopBackgroundTasks.make({ sessionId: SESSION, taskIds: null })
            );

            // The fake Harness stops them and reports none left.
            if (snapshot.live) emit(snapshot, HarnessEvent.BackgroundTasksChanged({ tasks: [] }));

            return;
          }

          case "approve":
            return yield* dispatch(
              Command.cases.RespondToApproval.make({
                sessionId: SESSION,
                requestId: yield* firstPending(),
                decision: ApprovalDecision.cases.Allow.make({ remember: false }),
              })
            );
          case "archive":
            return yield* dispatch(
              Command.cases.ArchiveSession.make({ sessionId: SESSION, deleteMergedBranch: false })
            );
          case "unarchive":
            return yield* dispatch(Command.cases.UnarchiveSession.make({ sessionId: SESSION }));
          case "openTerminal":
            return yield* dispatch(Command.cases.OpenInTerminal.make({ sessionId: SESSION }));
          case "returnTerminal":
            return yield* dispatch(Command.cases.ReturnFromTerminal.make({ sessionId: SESSION }));
          case "setModel":
            return yield* dispatch(
              Command.cases.SetModel.make({ sessionId: SESSION, model: `m${n}`, effort: null })
            );
          case "requestGrant":
          case "requestAttach": {
            const request =
              step.type === "requestGrant"
                ? grantRequest(`r${n}`, yield* working())
                : attachRequest(`r${n}`, yield* working());

            return yield* inEngine(
              Effect.flatMap(EventStore, (store) =>
                store.commit({
                  commandId: null,
                  decide: (model) =>
                    Effect.succeed(
                      decideSession(model.sessions.get(SESSION), {
                        type:
                          step.type === "requestGrant"
                            ? "grant.approvalRequested"
                            : "inspector.approvalRequested",
                        request,
                      }).events
                    ),
                })
              )
            );
          }

          case "requestApproval":
            return emit(
              snapshot,
              HarnessEvent.ApprovalRequested({
                turnId: yield* working(),
                requestId: RequestId.make(`r${n}`),
                kind: "command",
                title: "model",
                detail: null,
                options: [],
              })
            );
          case "lateApproval":
            return emit(
              snapshot,
              HarnessEvent.ApprovalRequested({
                turnId: yield* inEngine(Effect.flatMap(EventStore, (store) => store.model)).pipe(
                  Effect.map(
                    (model) =>
                      model.sessions.get(SESSION)!.turns.findLast((t) => t.status !== "working")!.id
                  )
                ),
                requestId: RequestId.make(`r${n}`),
                kind: "command",
                title: "late",
                detail: null,
                options: [],
              })
            );
          case "withdrawApproval":
            return emit(
              snapshot,
              HarnessEvent.ApprovalWithdrawn({ requestId: yield* firstPending() })
            );
          case "terminalTurn":
            return emit(
              snapshot,
              HarnessEvent.TurnStarted({ turnId: TurnId.make(`tui${n}`), prompt: "tui" })
            );
          case "backgroundTurn":
            return yield* reportNative(snapshot);
          case "reportBackground":
            return emit(
              snapshot,
              HarnessEvent.BackgroundTasksChanged({ tasks: [BACKGROUND_COMMAND] })
            );
          case "complete":
          case "failTurn":
            return emit(
              snapshot,
              HarnessEvent.TurnEnded({
                turnId: yield* working(),
                status: step.type === "complete" ? "completed" : "failed",
                error: step.type === "complete" ? null : "the Turn failed",
              })
            );
          case "stopAtLimit": {
            const live = driver.latest(SESSION)!;
            const before = live.interrupts;
            yield* dispatch(Command.cases.Interrupt.make({ sessionId: SESSION }));
            yield* waitUntil(() => live.interrupts > before);

            return emit(
              snapshot,
              HarnessEvent.TurnEnded({
                turnId: yield* working(),
                status: "failed",
                error: "usage limit",
                limit: resetHintOf(options),
              })
            );
          }

          case "limitTurn":
            return emit(
              snapshot,
              HarnessEvent.TurnEnded({
                turnId: yield* working(),
                status: "failed",
                error: "usage limit",
                limit: resetHintOf(options),
              })
            );
          case "exit":
          case "crash":
            return driver
              .latest(SESSION)!
              .emit(HarnessEvent.Exited({ error: step.type === "exit" ? null : "boom" }));
          case "restart":
            yield* Scope.close(scope, Exit.void);
            scope = yield* Scope.make();
            services = yield* Layer.buildWithScope(layer, scope);

            return;
        }
      });

    let snapshot = initialSnapshot();
    const done: Array<Step> = [];

    for (const step of steps) {
      const { next, rejection } = stepModel(snapshot, step, options);
      expect(rejection).toBeNull();
      yield* drive(snapshot, step);
      done.push(step);
      snapshot = next;
      yield* settle(observeModel(snapshot), done);
    }

    if (options.nativeWorker !== undefined) {
      const observedOwners = (yield* record())?.turns.map((turn) => turn.workerAttemptId);

      const expectedOwners = snapshot.machine.context.record?.turns.map(
        (turn) => turn.workerAttemptId
      );

      expect(observedOwners).toEqual(expectedOwners);
      yield* nativeFixture.after;
    }

    // Every command the machine refuses here, the Engine refuses, for the same reason.
    let refused = 0;

    for (const type of COMMAND_STEPS) {
      const { rejection } = stepModel(snapshot, { type }, options);

      if (rejection === null) continue;
      const result = yield* drive(snapshot, { type }).pipe(Effect.flip);
      expect(result).toBeInstanceOf(CommandRejected);
      expect(result instanceof CommandRejected ? result.reason : null).toBe(rejection);
      refused++;
    }

    yield* settle(observeModel(snapshot), done);

    // A late approval request (for a Turn that ended) changes nothing, in the model and the Engine.
    const late = stepModel(snapshot, { type: "lateApproval" }, options);

    if (late.next !== snapshot) {
      expect(observeModel(late.next)).toEqual(observeModel(snapshot));
      yield* drive(snapshot, { type: "lateApproval" });
      yield* Effect.sleep(5);
      yield* settle(observeModel(late.next), [...done, { type: "lateApproval" }]);
    }

    yield* Scope.close(scope, Exit.void);

    return refused;
  });

test("a usage hold keeps its reset across restart and Continue clears it", async () => {
  await Effect.runPromise(
    replay({ harness: "claude", liveCoAttach: false, switchModel: true }, [
      { type: "start" },
      { type: "limitTurn" },
      { type: "restart" },
      { type: "continue" },
    ])
  );
});

test.each(REJECTED_RESET_HINTS)(
  "the Engine drops a %s reset hint without dropping the hold",
  async (_, resetHint) => {
    await Effect.runPromise(
      replay({ harness: "claude", liveCoAttach: false, switchModel: true, resetHint }, [
        { type: "start" },
        { type: "limitTurn" },
        { type: "restart" },
        { type: "continue" },
      ])
    );
  }
);

test("a persisted Stop wins a racing quota report", async () => {
  await Effect.runPromise(
    replay({ harness: "claude", liveCoAttach: false, switchModel: true }, [
      { type: "start" },
      { type: "stopAtLimit" },
    ])
  );
});

test("a native background report starts a fresh Turn from Limited", async () => {
  await Effect.runPromise(
    replay({ harness: "claude", liveCoAttach: false, switchModel: true }, [
      { type: "start" },
      { type: "limitTurn" },
      { type: "backgroundTurn" },
      { type: "complete" },
    ])
  );
});

const quotaOwner = AttemptId.make("quota-owner");

for (const [label, worker] of [
  ["Review Stop commits before controller teardown", { owner: quotaOwner, pinned: null }],
  [
    "a replacement already holds a slot",
    { owner: quotaOwner, pinned: AttemptId.make("replacement") },
  ],
  [
    "the same Blocked Attempt holds its slot for a pending report",
    { owner: quotaOwner, pinned: quotaOwner },
  ],
  [
    "a worker assignment arrives after standalone admission",
    { owner: null, assigned: quotaOwner, pinned: null },
  ],
  [
    "a former standalone pins its newly assigned Attempt",
    { owner: null, assigned: quotaOwner, pinned: quotaOwner },
  ],
] as const) {
  test(`a native report when ${label}`, async () => {
    await Effect.runPromise(
      replay(
        {
          harness: "claude",
          liveCoAttach: false,
          switchModel: true,
          nativeWorker: worker,
        },
        [
          { type: "start" },
          { type: "reportBackground" },
          { type: "limitTurn" },
          { type: "backgroundTurn" },
        ]
      )
    );
  });
}

const suites: ReadonlyArray<ModelOptions> = [
  { harness: "claude", liveCoAttach: false, switchModel: true },
  { harness: "codex", liveCoAttach: true, switchModel: true },
];

for (const options of suites) {
  const paths = pathsFor(options);
  const handOff = options.liveCoAttach ? "live co-attach" : "sequential hand-off";
  describe(`session machine vs Engine: ${options.harness} (${handOff})`, () => {
    test(`${paths.states.length} shortest paths, one to every state`, async () => {
      let refused = 0;

      for (const steps of paths.states) {
        refused += await Effect.runPromise(replay(options, steps));
      }

      expect(refused).toBeGreaterThan(0);
    }, 120_000);

    test(`${paths.transitions.length} transition paths, one per state-changing transition`, async () => {
      const queue = [...paths.transitions];
      // A few Engines at a time: each is its own SQLite file and fake Harness.
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          while (queue.length > 0) {
            const steps = queue.shift()!;
            await Effect.runPromise(replay(options, steps));
          }
        })
      );
    }, 300_000);
  });
}

test("inspector approval preserves terminal control through Allow and return", async () => {
  await Effect.runPromise(
    replay({ harness: "codex", liveCoAttach: true, switchModel: true }, [
      { type: "start" },
      { type: "complete" },
      { type: "openTerminal" },
      { type: "terminalTurn" },
      { type: "requestAttach" },
      { type: "approve" },
      { type: "returnTerminal" },
    ])
  );
}, 30000);

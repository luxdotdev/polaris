import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "bun:test";
import {
  AgentSession,
  CommandId,
  ConstellationSettings,
  DomainEvent,
  type HarnessKind,
  PlanOperation,
  SessionId,
  type TaskDefinition,
  type Turn,
  WorkerPlacement,
  Workspace,
} from "@polaris/protocol";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Predicate,
  type Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";
import { A, AT, C, CID, HOST, LEAD, WS, draft, task } from "../../engine/constellation.testing.ts";
import { decideSession, type SessionInput } from "../../engine/session.ts";
import { registerWorkerAdmission } from "../../resources/workerAdmission.ts";
import { DaemonListening } from "../../transport/listening.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { ConstellationOwner } from "../runtime.ts";
import { withHandoverPreparation } from "../handover/index.ts";
import { ConstellationRuntime } from "../runtime.ts";
import {
  ConstellationDelivery,
  ConstellationSessionEffects,
  ConstellationRemoteDelivery,
  DeliveryObserved,
  DeliveryInputObserved,
  type DeliveryInputObservation,
  type DeliveryPacket,
} from "./index.ts";
import { WorktreeSetupService } from "../setup/index.ts";
import { newTurn } from "./turns.ts";
import { ConstellationDefaultsPath } from "../defaults.ts";
import { InspectionCheckouts } from "../inspection/checkout.ts";
import { inspectionRunnerLayer } from "../inspection/runner.ts";
import { type BranchStatusService, ConstellationBranchStatus } from "../transfers/branches.ts";

export const WORKER = SessionId.make("worker");

export const STANDALONE = SessionId.make("standalone");

export const session = (id: SessionId, harness: HarnessKind = "codex") =>
  new AgentSession({
    id,
    workspaceId: WS,
    harness,
    title: id,
    cwd: "/tmp",
    worktreeId: null,
    state: "idle",
    permissionMode: "supervised",
    model: "gpt-6.1-sol",
    effort: "high",
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: AT,
    updatedAt: AT,
  });

export const signal = Effect.fnUntraced(function* (id: SessionId, input: SessionInput) {
  const store = yield* EventStore;

  return yield* store.commit({
    commandId: null,
    decide: (model) => {
      const decision = decideSession(model.sessions.get(id), input);
      expect(decision.rejection).toBeNull();

      return Effect.succeed(decision.events);
    },
  });
});

export const send = Effect.fnUntraced(function* (id: SessionId, text: string = "Work") {
  const store = yield* EventStore;
  const record = (yield* store.model).sessions.get(id)!;

  return yield* signal(id, {
    type: "turn.send",
    turn: newTurn(record.session, text, new Date().toISOString()),
  });
});

const endTurn = Effect.fnUntraced(function* (
  id: SessionId,
  status: "completed" | "interrupted" | "failed" = "completed",
  at: string = AT
) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(id)?.turns.find((t) => t.status === "working");

  if (turn === undefined) throw new Error("no working Turn");
  yield* signal(id, { type: "harness.opened" });

  return yield* signal(id, {
    type: "harness.turnEnded",
    turnId: turn.id,
    status,
    at,
    checkpoint: null,
    error: status === "failed" ? "Harness failed" : null,
  });
});

export const finish = (...args: Parameters<typeof endTurn>) => endTurn(...args).pipe(Effect.asVoid);

class DeliveryWatermark extends Context.Service<
  DeliveryWatermark,
  SubscriptionRef.SubscriptionRef<number>
>()("polaris/test/constellation/DeliveryWatermark") {}

const deliveryObservation = Layer.effectContext(
  Effect.gen(function* () {
    const watermark = yield* SubscriptionRef.make(-1);

    return Context.make(DeliveryWatermark, watermark).pipe(
      Context.add(DeliveryObserved, (sequence) => SubscriptionRef.set(watermark, sequence))
    );
  })
);

/** Wait for recovery (the default) or a sequence the delivery observer subscribes to. */
export const awaitDelivery = Effect.fnUntraced(function* (sequence = 0) {
  const watermark = yield* DeliveryWatermark;

  yield* SubscriptionRef.changes(watermark).pipe(
    Stream.filter((observed) => observed >= sequence),
    Stream.take(1),
    Stream.runDrain
  );
});

export const finishObserved = Effect.fnUntraced(function* (...args: Parameters<typeof endTurn>) {
  const result = yield* endTurn(...args);

  const ended = Predicate.isTagged(result, "Committed")
    ? result.envelopes.find((item) => Predicate.isTagged(item.event, "TurnEnded"))
    : undefined;

  if (ended === undefined) throw new Error("No TurnEnded commit to observe");
  yield* awaitDelivery(ended.sequence);
});

/** Real time, though a world runs on a TestClock. */
const liveClock = Clock.Clock.defaultValue();

/** Poll a positive condition; the monotonic deadline is only a hang guard. */
export const wait = Effect.fnUntraced(function* (
  predicate: () => Effect.Effect<boolean>,
  timeoutMs: number = 10_000
) {
  const deadline = performance.now() + timeoutMs;

  do {
    if (yield* predicate()) return;
    yield* Effect.sleep("5 millis").pipe(Effect.provideService(Clock.Clock, liveClock));
  } while (performance.now() < deadline);

  if (yield* predicate()) return;

  throw new Error("delivery did not settle");
});

export const setup = Effect.fnUntraced(function* (
  settings: ConstellationSettings = ConstellationSettings.make({}),
  workerHarness: HarnessKind = "codex",
  tasks: ReadonlyArray<TaskDefinition> = [task()],
  assignee: SessionId = WORKER,
  leadHarness: HarnessKind = "codex"
) {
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
        ...[LEAD, WORKER, STANDALONE].map((id) =>
          DomainEvent.cases.SessionCreated.make({
            session: session(
              id,
              id === WORKER ? workerHarness : id === LEAD ? leadHarness : "codex"
            ),
          })
        ),
      ]),
  });
  const graphs = yield* Constellations;
  yield* graphs.command(
    { kind: "user" },
    CommandId.make("plan"),
    C.Plan.make({
      constellationId: CID,
      start: { workspaceId: WS, name: "Build", leadSessionId: LEAD, settings },
      operations: tasks.map((t) => PlanOperation.cases.Add.make({ task: t })),
    })
  );
  yield* graphs.command(
    { kind: "user" },
    CommandId.make("dispatch"),
    C.Dispatch.make({
      constellationId: CID,
      tasks: [{ taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: assignee }) }],
    })
  );
});

/** Relay fixtures have fake Turn runners and no resource pool; mount explicit no-op admission. */
export const fakeWorkerAdmission = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  id: SessionId
) {
  yield* registerWorkerAdmission(
    store,
    id,
    yield* Effect.scope,
    Effect.void,
    Effect.succeed(false)
  );
});

const inspectionRunner = inspectionRunnerLayer.pipe(
  Layer.provide(
    Layer.succeed(InspectionCheckouts)({
      open: () => Effect.succeed("/tmp/fake-inspection-checkout"),
      release: () => Effect.void,
    })
  ),
  Layer.provide(
    Layer.effect(
      ConstellationDefaultsPath,
      Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "polaris-defaults-"))),
        (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true }))
      ).pipe(Effect.map((dir) => join(dir, "constellation-settings.json")))
    )
  )
);

export const world = (
  file = ":memory:",
  options: {
    readonly listening?: Effect.Effect<void>;
    readonly canSteer?: boolean;
    readonly onCanSteer?: (id: SessionId) => Effect.Effect<void>;
    readonly wrapClock?: (clock: TestClock.TestClock) => TestClock.TestClock;
    /** The Harness has no Turn to take a steer for this Session (ENG-1156). */
    readonly refuseSteer?: (sessionId: SessionId) => boolean;
    readonly onRun?: (turn: Turn) => Effect.Effect<void, never, EventStore>;
    readonly onInputJob?: (observation: DeliveryInputObservation) => Effect.Effect<void>;
    readonly cutBeforeRun?: (turn: Turn, prompt: string) => boolean;
    readonly wrapStore?: (store: EventStore["Service"]) => EventStore["Service"];
    readonly attempt?: ReturnType<typeof draft>;
    readonly additionalAttempts?: ReadonlyArray<ReturnType<typeof draft>>;
    readonly remoteSend?: (packet: DeliveryPacket) => Effect.Effect<void | "expired">;
    readonly remoteExpire?: (
      constellationId: typeof CID,
      attemptId: ReturnType<typeof draft>["id"]
    ) => Effect.Effect<void>;
    /** Run the real Inspection runner, so a held Claim starts its Inspector. */
    readonly inspections?: boolean;
    /** Which remote workers' claimed heads have reached the Lead's repository (default: none). */
    readonly branches?: BranchStatusService;
    readonly runtime?: Layer.Layer<
      never,
      never,
      EventStore | ConstellationSessionEffects | WorktreeSetupService
    >;
  } = {}
) => {
  const turns: Turn[] = [];
  const prompts: string[] = [];
  const steers: string[] = [];
  const retired: SessionId[] = [];

  const sqlite = EventStore.layerSqlite(file);

  const storeLayer =
    options.wrapStore === undefined
      ? sqlite
      : Layer.effect(EventStore, Effect.map(EventStore, options.wrapStore)).pipe(
          Layer.provide(sqlite)
        );

  const effects = Layer.effect(
    ConstellationSessionEffects,
    Effect.gen(function* () {
      const store = yield* EventStore;

      return {
        runTurn: (turn: Turn, prompt: string) =>
          Effect.gen(function* () {
            if (options.cutBeforeRun?.(turn, prompt) === true) return;
            turns.push(turn);
            prompts.push(prompt);
            yield* signal(turn.sessionId, { type: "harness.opened" }).pipe(
              Effect.provideService(EventStore, store),
              Effect.orDie
            );

            if (options.onRun !== undefined)
              yield* options.onRun(turn).pipe(Effect.provideService(EventStore, store));
          }),
        canSteer: (id) =>
          (options.onCanSteer?.(id) ?? Effect.void).pipe(Effect.as(options.canSteer ?? true)),
        steer: (id: SessionId, text: string) =>
          Effect.sync(() => {
            if (options.refuseSteer?.(id) === true) return false;
            steers.push(text);

            return true;
          }),
        interrupt: (id: SessionId) =>
          finish(id, "interrupted").pipe(Effect.provideService(EventStore, store), Effect.orDie),
        retire: (id: SessionId) =>
          Effect.sync(() => {
            retired.push(id);
          }),
      };
    })
  ).pipe(Layer.provideMerge(storeLayer));

  const runtime = withHandoverPreparation({
    prepare: () =>
      Effect.succeed({
        attempts: [options.attempt ?? draft(), ...(options.additionalAttempts ?? [])],
        newLeadSessionId: null,
        claimProbe: { dirtyPaths: [], branch: "polaris/A", head: "head" },
        recordedChecks: [],
      }),
    resumeWorking: () => Effect.void,
    afterCommit: () => Effect.void,
  });

  const configured = WorktreeSetupService.layer.pipe(Layer.provideMerge(effects));

  const delivery =
    options.inspections === true
      ? ConstellationDelivery.layer.pipe(Layer.provideMerge(inspectionRunner))
      : ConstellationDelivery.layer;

  const layer = Layer.mergeAll(
    Constellations.layer,
    delivery.pipe(Layer.provideMerge(deliveryObservation))
  ).pipe(
    Layer.provideMerge(
      (options.runtime ?? Layer.succeed(ConstellationRuntime)(runtime)).pipe(
        Layer.provide(configured)
      )
    ),
    Layer.provideMerge(configured),
    Layer.provide(Layer.succeed(DaemonListening)(options.listening ?? Effect.void)),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provide(Layer.succeed(DeliveryInputObserved)(options.onInputJob)),
    Layer.provide(
      options.branches === undefined
        ? Layer.empty
        : Layer.succeed(ConstellationBranchStatus)(options.branches)
    ),
    Layer.provide(
      Layer.succeed(ConstellationRemoteDelivery)({
        send: options.remoteSend ?? (() => Effect.never),
        expire: options.remoteExpire ?? (() => Effect.void),
      })
    )
  );

  const run = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      | Scope.Scope
      | Constellations
      | ConstellationDelivery
      | DeliveryWatermark
      | EventStore
      | ConstellationSessionEffects
      | WorktreeSetupService
    >
  ) =>
    Effect.runPromise(
      effect.pipe(
        Effect.scoped,
        Effect.provide(layer),
        Effect.provide(
          options.wrapClock === undefined
            ? TestClock.layer({ warningDelay: "1 hour" })
            : Layer.effect(
                Clock.Clock,
                TestClock.make({ warningDelay: "1 hour" }).pipe(Effect.map(options.wrapClock))
              )
        )
      )
    );

  return { run, turns, prompts, steers, retired, runtime };
};

/** When the Stopped notice was queued, from the fold. */
const stoppedAt = Effect.gen(function* () {
  const r = (yield* (yield* EventStore).model).constellations.get(CID)!;
  const notice = [...r.notifications.values()].find((n) => Predicate.isTagged(n.item, "Stopped"));

  return notice === undefined ? null : Date.parse(notice.queuedAt);
});

/** The brief ends silently, the nudge Turn ends silently too: the Lead hears Stopped. */
export const silentTwice = Effect.fnUntraced(function* (
  w: ReturnType<typeof world>,
  attemptId: string
) {
  yield* TestClock.setTime(Date.now());
  const record = (yield* (yield* EventStore).model).sessions.get(WORKER)!;
  yield* signal(WORKER, {
    type: "turn.send",
    turn: newTurn(record.session, "Brief", new Date().toISOString(), `${attemptId}:start`),
  });
  yield* (yield* ConstellationDelivery).start();
  yield* finish(WORKER, "completed", new Date().toISOString());
  yield* wait(() => Effect.succeed(w.turns.length === 1));
  yield* finish(WORKER, "completed", new Date().toISOString());
  const store = yield* EventStore;
  yield* wait(() =>
    stoppedAt.pipe(
      Effect.map((at) => at !== null),
      Effect.provideService(EventStore, store)
    )
  );

  return (yield* stoppedAt)!;
});

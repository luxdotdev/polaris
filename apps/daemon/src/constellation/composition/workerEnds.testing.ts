import {
  Attempt,
  AttemptId,
  CommandId,
  DomainEvent,
  type Constellation,
  HostId,
  type PlanLimit,
  PlanOperation,
  RemoteWorkerAssignment,
  SessionId,
  WorkerPlacement,
  Workspace,
} from "@polaris/protocol";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  type Scope,
  Semaphore,
  Struct,
} from "effect";
import { TestClock } from "effect/testing";
import {
  A,
  AT,
  B,
  CID,
  HOST,
  LEAD,
  WS,
  ctx,
  draft,
  planned,
  task,
  C,
} from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { decideSession } from "../../engine/session.ts";
import type { FakeDriver } from "../../engine/testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/model.ts";
import { session, wait } from "../delivery/testing.ts";
import { ConstellationOutbox, RemoteAssignments, TransferStorage } from "../transfers/index.ts";
import { compositionOn, compositionResources } from "./composition.testing.ts";

export const WORKER_HOST = HostId.make("worker-host");

/** The worker under test, and the one waiting for the Host's only slot. */
export const FIRST = SessionId.make("first-worker");

export const NEXT = SessionId.make("next-worker");

export const FIRST_ATTEMPT = AttemptId.make("a1");

export const STARTUP_ERROR = "Worker startup failed: The Polaris MCP endpoint did not answer";

const attemptOn = (hostId: HostId, taskId: typeof A, id: string, sessionId: SessionId) =>
  Attempt.make(Struct.assign(draft(taskId, id, sessionId), { hostId }));

/** The owner's own events for independent Tasks, each dispatched to its own worker. */
const graphEvents = (hostId: HostId, alone: boolean) => {
  const attempts = [
    attemptOn(hostId, A, FIRST_ATTEMPT, FIRST),
    ...(alone ? [] : [attemptOn(hostId, B, "b1", NEXT)]),
  ];

  const tasks = attempts.map(({ taskId }) => task(taskId));

  const { events: plan } = decideConstellation(
    undefined,
    C.Plan.make({
      constellationId: CID,
      start: { name: "Build", workspaceId: WS, leadSessionId: LEAD },
      operations: tasks.map((definition) => PlanOperation.cases.Add.make({ task: definition })),
    }),
    ctx()
  );

  const { events: dispatch } = decideConstellation(
    planned(tasks),
    C.Dispatch.make({
      constellationId: CID,
      tasks: attempts.map((attempt) => ({
        taskId: attempt.taskId,
        worker: WorkerPlacement.cases.Existing.make({ sessionId: attempt.sessionId }),
      })),
    }),
    ctx({ attempts })
  );

  return [...plan, ...dispatch];
};

export type StartedAs = "ready" | "failed" | "failed before a restart";

const seedHost = Effect.fnUntraced(function* (
  sessions: ReadonlyArray<SessionId>,
  graph: ReadonlyArray<DomainEvent>,
  first: StartedAs
) {
  const store = yield* EventStore;

  const seeded = sessions.map((id) =>
    id === FIRST && first !== "ready"
      ? patchSession(session(id), { state: "failed", lastError: STARTUP_ERROR })
      : session(id)
  );

  yield* store
    .commit({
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
          ...seeded.flatMap(
            (value) => decideSession(undefined, { type: "session.fork", session: value }).events
          ),
          ...graph,
        ]),
    })
    .pipe(Effect.orDie);

  if (first === "failed before a restart" && sessions.includes(FIRST))
    yield* store
      .commit({
        commandId: CommandId.make(`${FIRST_ATTEMPT}:startup-failed`),
        internalReceipt: "startup",
        decide: () => Effect.succeed([]),
      })
      .pipe(Effect.orDie);
});

/** The workers' Harness, whose automatic Continue hangs from `entered` until `release`. */
export interface HangingHarness {
  readonly driver: FakeDriver;
  /** The Lead's own Harness, for a Lead on another Host. */
  readonly lead: FakeDriver;
  readonly entered: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}

/** One Host slot, released with the scope that took it. */
const holding = (slot: Semaphore.Semaphore) =>
  Effect.acquireRelease(slot.take(1), () => slot.release(1)).pipe(Effect.asVoid);

const prompts = (driver: FakeDriver, id: SessionId) =>
  driver.sessions
    .filter(({ options }) => options.sessionId === id)
    .flatMap(({ turns }) => turns.map(({ prompt }) => prompt));

/**
 * The production composition with both workers dispatched and room for one. On `remote`, a second
 * Host runs the workers and `relay` carries what it queued to the Lead's Host, as the app does.
 */
export const workerEnds = (
  where: "local" | "remote",
  first: StartedAs | "alone",
  harness: HangingHarness,
  scenario: (f: WorkerEndsFixture) => Effect.Effect<void, unknown, Scope.Scope>,
  /** The Plan Limits the workers' Host knows; the Lead's own Host never does. */
  limits: ReadonlyArray<PlanLimit> = []
) => {
  const ownerRoot = newTempDir("worker-ends-o-", { short: true });
  const workerRoot = newTempDir("worker-ends-w-", { short: true });

  return Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(fixture(where, first, harness, ownerRoot, workerRoot, limits), scenario)
    )
  ).finally(() => {
    removeTempDir(ownerRoot);
    removeTempDir(workerRoot);
  });
};

const fixture = Effect.fnUntraced(function* (
  where: "local" | "remote",
  given: StartedAs | "alone",
  { driver, lead, entered, release }: HangingHarness,
  ownerRoot: string,
  workerRoot: string,
  limits: ReadonlyArray<PlanLimit>
) {
  const remote = where === "remote";
  const alone = given === "alone";
  const first = alone ? "ready" : given;
  const events = graphEvents(remote ? WORKER_HOST : HOST, alone);
  const clock = yield* TestClock.make();
  yield* clock.setTime(Date.now());
  const ticking: Array<Fiber.Fiber<void>> = [];
  yield* Effect.addFinalizer(() => Effect.forEach(ticking, Fiber.interrupt));
  const slot = yield* Semaphore.make(1);
  const resources = compositionResources(() => holding(slot));
  const leadDriver = remote ? lead : driver;
  const timed = Layer.provide(Layer.succeed(Clock.Clock)(clock));

  const owner = yield* Layer.build(
    compositionOn(ownerRoot, {
      driver: leadDriver,
      resources: remote ? compositionResources() : resources,
      limits: remote ? [] : limits,
      seed: seedHost(remote ? [LEAD] : [LEAD, FIRST, NEXT], events, first),
    }).pipe(timed)
  );

  const worker = remote
    ? yield* Layer.build(
        compositionOn(workerRoot, {
          driver,
          resources,
          seed: seedHost([FIRST, NEXT], [], first),
          host: WORKER_HOST,
          limits,
        }).pipe(timed)
      )
    : owner;

  // Runs before the Layers close: the hung Continue ends, and their timeouts still run out.
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      Deferred.doneUnsafe(release, Effect.void);
      ticking.push(Effect.runFork(wait(() => Effect.as(clock.adjust("1 second"), false))));
    })
  );

  const assign = Effect.fnUntraced(function* (current: Constellation) {
    for (const attempt of current.attempts)
      yield* Context.get(worker, RemoteAssignments).set(
        RemoteWorkerAssignment.make({ graph: current, attemptId: attempt.id, repoPath: "/tmp" })
      );
  });

  const ownerStore = Context.get(owner, EventStore);
  const record = Effect.map(ownerStore.model, (model) => model.constellations.get(CID)!);

  if (remote) yield* assign((yield* record).graph);

  const relay = Effect.gen(function* () {
    const storage = Context.get(worker, TransferStorage);
    yield* wait(() => Effect.map(Effect.orDie(storage.packets), (packets) => packets.length > 0));
    const packets = yield* storage.packets;

    for (const packet of packets) yield* Context.get(owner, ConstellationOutbox).apply(packet);

    return packets;
  });

  const advanceUntil = (done: () => boolean) =>
    wait(() =>
      Effect.suspend(() =>
        done() ? Effect.succeed(true) : clock.adjust("1 second").pipe(Effect.as(false))
      )
    );

  return {
    clock,
    advanceUntil,
    continueEntered: () => Deferred.isDoneUnsafe(entered),
    /** Another worker takes the slot; it is given back at once. */
    takeSlot: Effect.scoped(holding(slot)),
    driver,
    worker,
    owner,
    record,
    relay,
    assign,
    prompts: (id: SessionId) => prompts(driver, id),
    leadPrompts: () => prompts(leadDriver, LEAD),
    awaitPrompt: (id: SessionId) => wait(() => Effect.sync(() => prompts(driver, id).length > 0)),
  };
});

export type WorkerEndsFixture = Effect.Success<ReturnType<typeof fixture>>;

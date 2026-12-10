import { join } from "node:path";
import {
  AgentSession,
  Attempt,
  AttemptId,
  Constellation,
  ConstellationId,
  ConstellationOutboxEntry,
  ConstellationOutboxPacket,
  ConstellationSettings,
  DomainEvent,
  HostId,
  RemoteWorkerAssignment,
  SessionId,
  Task,
  TaskId,
  WorkspaceId,
} from "@polaris/protocol";
import type { HostScheduler, Schedule, SchedulerSettle } from "@anomaly/tear/host";
import { StepScheduler } from "@anomaly/tear/host/schedule";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Scheduler,
  Schema,
  Scope,
  Struct,
} from "effect";
import { C, draft, report } from "../../engine/constellation.testing.ts";
import { McpTokens } from "../../mcp/index.ts";
import { HostResources } from "../../resources/index.ts";
import { hasWorkerAdmission, resetAdmissionOf } from "../../resources/workerAdmission.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { RemoteAssignments, RemoteWorkers, type RemoteWorkerHooks } from "./assignments.ts";
import { remoteWorkingAttemptsLayer } from "./remoteWorking.ts";
import { TransferStorage } from "./storage.ts";

const EPOCH_MS = 1_767_225_600_000;

const OWNER_HOST = HostId.make("owner-host");

const WORKER_HOST = HostId.make("worker-host");

const CID = ConstellationId.make("c-remote-tear");

const WS = WorkspaceId.make("ws-remote-tear");

const LEAD = SessionId.make("lead-session");

const WORKER_SESSION = SessionId.make("worker-session-1");

const TASK_ID = TaskId.make("A1");

const ATTEMPT_ID = AttemptId.make("attempt-1");

const CREATED_AT = "2026-01-01T00:00:00.000Z";

interface SnapshotSpec {
  readonly revision: number;
  readonly attemptState: "working" | "blocked" | "accepted";
  readonly graphState: "running" | "paused";
}

const SNAPSHOTS: ReadonlyArray<SnapshotSpec> = [
  { revision: 1, attemptState: "working", graphState: "running" },
  { revision: 2, attemptState: "working", graphState: "paused" },
  { revision: 3, attemptState: "blocked", graphState: "running" },
  { revision: 4, attemptState: "working", graphState: "running" },
  { revision: 5, attemptState: "working", graphState: "running" },
  { revision: 6, attemptState: "accepted", graphState: "running" },
];

type Act =
  | { readonly op: "set"; readonly revision: number }
  | { readonly op: "resumeWorking" }
  | { readonly op: "claimed" }
  | { readonly op: "restartStartup" };

const ReplySchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("set"),
    revision: Schema.Number,
    ok: Schema.Boolean,
  }),
  Schema.Struct({
    op: Schema.Literal("resumeWorking"),
    ok: Schema.Boolean,
  }),
  Schema.Struct({
    op: Schema.Literal("claimed"),
    ok: Schema.Boolean,
  }),
  Schema.Struct({
    op: Schema.Literal("restartStartup"),
    ok: Schema.Boolean,
    restarted: Schema.Boolean,
  }),
]);

type Reply = Schema.Schema.Type<typeof ReplySchema>;

const decodeReply = Schema.decodeUnknownSync(ReplySchema);

interface Snap {
  readonly storedRevision: number | null;
  readonly storedState: string | null;
  readonly storedGraphState: string | null;
  readonly activeHolds: number;
  readonly peakHolds: number;
  readonly hasAdmission: boolean;
  readonly resetEligible: boolean | null;
  readonly claimed: boolean;
}

const flushMicrotasks = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
};

class EffectStepScheduler implements HostScheduler {
  readonly steps = new StepScheduler();
  private now = EPOCH_MS;
  private nextDispatcherId = 1;
  private readonly queues = new Map<number, Array<() => void>>();
  private readonly sleeps: Array<{ due: number; wake: () => void }> = [];
  private running: Array<{ done: boolean }> = [];
  readonly context: Context.Context<never>;
  readonly layer: Layer.Layer<never>;

  constructor(maxOps = 4) {
    const capOps = Math.max(3, maxOps);

    const scheduler: Scheduler.Scheduler = {
      executionMode: "async",
      shouldYield: (fiber) => fiber.currentOpCount >= capOps,
      makeDispatcher: () => {
        const id = this.nextDispatcherId++;
        const queue: Array<() => void> = [];
        this.queues.set(id, queue);

        return {
          scheduleTask: (task) => {
            queue.push(task);
          },
          flush: () => {
            while (queue.length > 0) queue.shift()?.();
          },
        };
      },
    };

    const clock: Clock.Clock = {
      currentTimeMillisUnsafe: () => this.now,
      currentTimeMillis: Effect.sync(() => this.now),
      currentTimeNanosUnsafe: () => BigInt(this.now) * 1_000_000n,
      currentTimeNanos: Effect.sync(() => BigInt(this.now) * 1_000_000n),
      monotonicTimeNanosUnsafe: () => BigInt(this.now - EPOCH_MS) * 1_000_000n,
      monotonicTimeNanos: Effect.sync(() => BigInt(this.now - EPOCH_MS) * 1_000_000n),
      sleep: (duration) =>
        Effect.callback<void>((resume) => {
          const ms = Math.max(0, Math.ceil(Duration.toMillis(duration)));
          const entry = { due: this.now + ms, wake: () => resume(Effect.void) };
          this.sleeps.push(entry);

          return Effect.sync(() => {
            const idx = this.sleeps.indexOf(entry);

            if (idx >= 0) this.sleeps.splice(idx, 1);
          });
        }),
    };

    this.context = Context.make(Scheduler.Scheduler, scheduler).pipe(
      Context.add(Scheduler.MaxOpsBeforeYield, capOps),
      Context.add(Clock.Clock, clock)
    );
    this.layer = Layer.succeedContext(this.context);
  }

  begin(schedule: Schedule | undefined, continuation = false) {
    this.steps.begin(schedule, continuation);
    this.running = [];
  }

  log() {
    return this.steps.log();
  }

  teardown() {
    this.queues.clear();
    this.sleeps.length = 0;
    this.running = [];
  }

  private runnableIds(): Array<{ id: string }> {
    const ready: Array<{ id: string }> = [];

    for (const [id, q] of this.queues) if (q.length > 0) ready.push({ id: String(id) });

    return ready;
  }

  private async pump(until: () => boolean, maxQuanta = 30_000) {
    for (let q = 0; q < maxQuanta; q++) {
      if (until()) return true;
      const ready = this.runnableIds();

      if (ready.length > 0) {
        const chosen = this.steps.pick(ready);
        const task = this.queues.get(Number(chosen.id))?.shift();
        task?.();
        continue;
      }

      await flushMicrotasks();

      if (this.runnableIds().length === 0) return until();
    }

    return until();
  }

  /** Runs one effect to its end now, outside a step's batch (open, observe, close). */
  runNow<A, E>(effect: Effect.Effect<A, E, never>): Promise<A> {
    return this.runIn(effect, true);
  }

  /** Runs a step's effect; the batch starts once every concurrent call of the step has arrived. */
  run<A, E>(effect: Effect.Effect<A, E, never>): Promise<A> {
    return this.runIn(effect, false);
  }

  private async runIn<A, E>(effect: Effect.Effect<A, E, never>, solo: boolean): Promise<A> {
    const entry = { done: false };
    const fiber = Effect.runForkWith(this.context)(Effect.yieldNow.pipe(Effect.andThen(effect)));

    const result = new Promise<A>((resolve, reject) => {
      fiber.addObserver((exit) => {
        entry.done = true;

        if (Exit.isSuccess(exit)) resolve(exit.value);
        else reject(exit.cause);
      });
    });

    if (!solo) this.running.push(entry);

    if (solo || this.running.length >= this.steps.expectedCalls()) {
      const batch = solo ? [entry] : this.running;

      if (!solo) this.running = [];
      const ok = await this.pump(() => batch.every((e) => e.done));

      if (!ok) throw new Error("EffectStepScheduler: effect stalled before settling");
    }

    return result;
  }

  async settle(): Promise<SchedulerSettle> {
    await this.pump(() => false);

    return { settled: true, reason: "idle", pendingIo: [], nextTimerNs: null };
  }
}

const makeAttempt = (spec: SnapshotSpec, repoPath: string) => {
  const base = Struct.assign(draft(TASK_ID, ATTEMPT_ID, WORKER_SESSION), {
    hostId: WORKER_HOST,
    worktree: `${repoPath}/wt-a1`,
    branch: "polaris/a1",
    base: "deadbeef",
    state: spec.attemptState,
  });

  if (spec.attemptState === "blocked") {
    return Attempt.make(
      Struct.assign(base, {
        blockedOn: [],
        blockedReason: "Waiting",
        blockedAt: CREATED_AT,
      })
    );
  }

  return Attempt.make(base);
};

const makeAssignment = (spec: SnapshotSpec, repoPath: string) =>
  RemoteWorkerAssignment.make({
    graph: Constellation.make({
      id: CID,
      hostId: OWNER_HOST,
      workspaceId: WS,
      leadSessionId: LEAD,
      name: "remote-assignments-tear",
      state: spec.graphState,
      revision: spec.revision,
      settings: ConstellationSettings.make({}),
      tasks: [
        Task.make({
          id: TASK_ID,
          title: "Remote worker task",
          brief: "Do the work",
          deps: [],
          kind: "task",
          revision: 0,
          canceled: false,
        }),
      ],
      attempts: [makeAttempt(spec, repoPath)],
      pendingNotifications: [],
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    }),
    attemptId: ATTEMPT_ID,
    repoPath,
  });

const seedWorkerSession = () =>
  DomainEvent.cases.SessionCreated.make({
    session: AgentSession.make({
      id: WORKER_SESSION,
      workspaceId: WS,
      harness: "codex",
      title: "Remote worker",
      cwd: "/tmp/remote-tear",
      worktreeId: null,
      state: "idle",
      permissionMode: "supervised",
      model: null,
      effort: null,
      parentSessionId: null,
      forkedFromTurnId: null,
      harnessCursor: null,
      turnCount: 0,
      contextUsage: null,
      lastError: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    }),
  });

interface App {
  readonly scheduler: EffectStepScheduler;
  readonly scope: Scope.Closeable;
  readonly repoPath: string;
  readonly store: EventStore["Service"];
  readonly storage: TransferStorage["Service"];
  readonly assignments: RemoteAssignments["Service"];
  readonly workers: RemoteWorkerHooks;
  readonly getHolds: () => { readonly active: number; readonly peak: number };
  readonly claims: { count: number };
}

/** As the outbox queues a Claim: the packet first, so the Attempt reads as claimed, then the stop. */
const queueClaim = (app: App, n: number) =>
  app.storage
    .enqueue(
      ConstellationOutboxPacket.make({
        entry: ConstellationOutboxEntry.make({
          id: `claim-${n}`,
          ownerHostId: OWNER_HOST,
          workerHostId: WORKER_HOST,
          constellationId: CID,
          sessionId: WORKER_SESSION,
          attemptId: ATTEMPT_ID,
          command: C.WorkerClaim.make({
            constellationId: CID,
            attemptId: ATTEMPT_ID,
            claim: report(),
          }),
        }),
        claimProbe: null,
        recordedChecks: [],
      })
    )
    .pipe(Effect.orDie, Effect.andThen(app.workers.claimed(ATTEMPT_ID)));

const daemon = host<App, Act, Reply, Snap>({
  async open(ctx) {
    const scheduler = new EffectStepScheduler(4);
    const scope = Scope.makeUnsafe();
    const repoPath = ctx.dataDir;
    let activeHolds = 0;
    let peakHolds = 0;

    const resources = HostResources.of({
      get: Effect.die("unused"),
      declare: () => Effect.die("unused"),
      remove: () => Effect.die("unused"),
      release: () => Effect.die("unused"),
      setWorkerCap: () => Effect.die("unused"),
      acquire: () => Effect.die("unused"),
      acquireWorker: () =>
        Effect.acquireRelease(
          Effect.sync(() => {
            activeHolds++;

            if (activeHolds > peakHolds) peakHolds = activeHolds;
          }),
          () =>
            Effect.sync(() => {
              activeHolds--;
            })
        ),
    });

    const baseLayer = Layer.mergeAll(
      EventStore.layerSqlite(":memory:"),
      TransferStorage.layer(":memory:"),
      McpTokens.layer(join(ctx.dataDir, "tokens.sqlite")),
      Layer.succeed(HostResources)(resources),
      Layer.succeed(ConstellationOwner)(WORKER_HOST),
      Layer.mock(ConstellationWorktrees)({ cleanup: () => Effect.succeed([]) })
    ).pipe(Layer.provideMerge(scheduler.layer));

    const workersLayer = remoteWorkingAttemptsLayer({
      prepare: () => Effect.die("unused"),
      start: () => Effect.void,
      resume: () => Effect.void,
      failed: () => Effect.void,
    }).pipe(Layer.provideMerge(baseLayer));

    const fullLayer = RemoteAssignments.layer.pipe(Layer.provideMerge(workersLayer));
    const built = await scheduler.runNow(Layer.buildWithScope(fullLayer, scope));
    const store = Context.get(built, EventStore);

    await scheduler.runNow(
      store.commit({
        commandId: null,
        decide: () => Effect.succeed([seedWorkerSession()]),
      })
    );

    return {
      scheduler,
      scope,
      repoPath,
      store,
      storage: Context.get(built, TransferStorage),
      assignments: Context.get(built, RemoteAssignments),
      workers: Context.get(built, RemoteWorkers),
      getHolds: () => ({ active: activeHolds, peak: peakHolds }),
      claims: { count: 0 },
    };
  },
  scheduler: (app) => app.scheduler,
  async act(app, action) {
    if (action.op === "set") {
      const spec = SNAPSHOTS.find((s) => s.revision === action.revision)!;
      await app.scheduler.run(app.assignments.set(makeAssignment(spec, app.repoPath)));

      return { op: "set", revision: action.revision, ok: true };
    }

    if (action.op === "resumeWorking") {
      await app.scheduler.run(app.assignments.resumeWorking());

      return { op: "resumeWorking", ok: true };
    }

    if (action.op === "claimed") {
      await app.scheduler.run(queueClaim(app, ++app.claims.count));

      return { op: "claimed", ok: true };
    }

    const restarted = await app.scheduler.run(app.workers.restartStartup!(CID, ATTEMPT_ID));

    return { op: "restartStartup", ok: true, restarted };
  },
  async observe(app) {
    const stored = await app.scheduler.runNow(
      Effect.map(app.storage.assignments.pipe(Effect.orDie), (list) =>
        list.find((a) => a.attemptId === ATTEMPT_ID)
      )
    );

    const attempt = stored?.graph.attempts.find((a) => a.id === ATTEMPT_ID);
    const holds = app.getHolds();

    return {
      storedRevision: stored?.graph.revision ?? null,
      storedState: attempt?.state ?? null,
      storedGraphState: stored?.graph.state ?? null,
      activeHolds: holds.active,
      peakHolds: holds.peak,
      hasAdmission: hasWorkerAdmission(app.store, WORKER_SESSION),
      resetEligible: resetAdmissionOf(app.store, WORKER_SESSION)?.eligible ?? null,
      claimed: (await app.scheduler.runNow(app.storage.claimedAttempts.pipe(Effect.orDie))).has(
        ATTEMPT_ID
      ),
    };
  },
  async close(app) {
    await app.scheduler.runNow(Scope.close(app.scope, Exit.void));
  },
});

interface State {
  maxRevision: number;
}

const checkRevisionMonotonic = (snap: Snap, maxRevision: number) => {
  if (maxRevision <= 0) return;

  assert(
    snap.storedRevision !== null && snap.storedRevision >= maxRevision,
    "stored-revision-never-decreases",
    `expected stored revision >= ${maxRevision}, observed ${String(snap.storedRevision)}`
  );
};

const checkWorkerAdmissions = (snap: Snap) => {
  assert(
    snap.peakHolds <= 1 && snap.activeHolds <= 1,
    "at-most-one-worker-admission",
    `observed activeHolds=${snap.activeHolds}, peakHolds=${snap.peakHolds}`
  );

  if (snap.storedState === "accepted" || snap.claimed) {
    assert(
      snap.activeHolds === 0 && !snap.hasAdmission,
      "every-forked-scope-closes",
      `expected 0 holds and no admission once claimed or accepted, got holds=${snap.activeHolds} hasAdmission=${String(snap.hasAdmission)}`
    );
  }

  if ((snap.storedState === "working" || snap.storedState === "blocked") && !snap.claimed) {
    assert(
      snap.hasAdmission,
      "unclaimed-assignment-holds-admission",
      `expected an admission for the stored ${snap.storedState} Attempt, got none`
    );
  }

  if (snap.storedGraphState === "paused" && snap.hasAdmission) {
    assert(
      snap.resetEligible === false,
      "paused-withdraws-reset-eligibility",
      `expected resetEligible=false while paused, got ${String(snap.resetEligible)}`
    );
  }
};

export default test<Act, State, { daemon: typeof daemon }>({
  id: "remote-worker-assignments",
  maxSteps: 16,
  concurrency: 2,
  hosts: { daemon },
  state: () => ({ maxRevision: 0 }),
  choices(): Choice<Act>[] {
    const items: Choice<Act>[] = [
      choice<Act>({ op: "resumeWorking" }, 2),
      choice<Act>({ op: "claimed" }, 2),
      choice<Act>({ op: "restartStartup" }, 2),
    ];

    for (const spec of SNAPSHOTS)
      items.push(choice<Act>({ op: "set", revision: spec.revision }, 3));

    return items;
  },
  act(w, action) {
    w.hosts.daemon.send(action);
  },
  reply(w, _sent, rawReply) {
    const reply = decodeReply(rawReply);

    if (reply.op === "set" && reply.ok && reply.revision > w.state.maxRevision)
      w.state.maxRevision = reply.revision;
  },
  check(w) {
    const snap = w.snapshots.daemon;
    checkRevisionMonotonic(snap, w.state.maxRevision);
    checkWorkerAdmissions(snap);
  },
});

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
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Match,
  Schema,
  Scope,
  Struct,
} from "effect";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { C, draft, report } from "../../engine/constellation.testing.ts";
import { McpTokens } from "../../mcp/index.ts";
import { HostResources } from "../../resources/index.ts";
import {
  hasLiveWorkerAdmission,
  hasWorkerAdmission,
  resetAdmissionOf,
} from "../../resources/workerAdmission.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { RemoteAssignments, RemoteWorkers, type RemoteWorkerHooks } from "./assignments.ts";
import { remoteWorkerProbe, remoteWorkingAttemptsLayer } from "./remoteWorking.ts";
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

const INTERRUPT_YIELDS = [0, 1, 3, 8, 13, 21, 34, 55];

const MAX_STEPS = 16;

interface Worker {
  readonly cid: ConstellationId;
  readonly taskId: TaskId;
  readonly attemptId: AttemptId;
  readonly sessionId: SessionId;
}

const FIRST: Worker = {
  cid: CID,
  taskId: TASK_ID,
  attemptId: ATTEMPT_ID,
  sessionId: WORKER_SESSION,
};

/** Assigned only as the host shuts down, so its registration is always fresh. */
const LAST: Worker = {
  cid: ConstellationId.make("c-remote-tear-shutdown"),
  taskId: TaskId.make("B1"),
  attemptId: AttemptId.make("attempt-shutdown"),
  sessionId: SessionId.make("worker-session-shutdown"),
};

// Quanta after the last worker's token write, past the end of its registration.
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

const SHUTDOWN_YIELDS = range(32);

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
  | { readonly op: "interruptedSet"; readonly revision: number; readonly yields: number }
  | { readonly op: "shutdownDuringStart"; readonly yields: number; readonly pad: number }
  | { readonly op: "resumeWorking" }
  | { readonly op: "claimed" }
  | { readonly op: "restartStartup" }
  | { readonly op: "archive" };

const ReplySchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("set"),
    revision: Schema.Number,
    ok: Schema.Boolean,
  }),
  Schema.Struct({
    op: Schema.Literal("interruptedSet"),
    revision: Schema.Number,
  }),
  Schema.Struct({
    op: Schema.Literal("shutdownDuringStart"),
    yields: Schema.Number,
    pad: Schema.Number,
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
  Schema.Struct({ op: Schema.Literal("archive") }),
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
  readonly liveAdmission: boolean;
  /** The published working entry: its scope open and its worker fiber begun, or null. */
  readonly working: { readonly scopeOpen: boolean; readonly workerBegun: boolean } | null;
  readonly resetEligible: boolean | null;
  readonly pausedStarts: number;
  readonly claimed: boolean;
  readonly archived: boolean;
  /** How many ends of the Attempt this Host queued for the Lead's. */
  readonly ends: number;
  /** The last worker's live admission or working entry is published. */
  readonly lastPublished: boolean;
}

const makeAttempt = (spec: SnapshotSpec, repoPath: string, worker: Worker) => {
  const base = Struct.assign(draft(worker.taskId, worker.attemptId, worker.sessionId), {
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

const makeAssignment = (spec: SnapshotSpec, repoPath: string, worker: Worker = FIRST) =>
  RemoteWorkerAssignment.make({
    graph: Constellation.make({
      id: worker.cid,
      hostId: OWNER_HOST,
      workspaceId: WS,
      leadSessionId: LEAD,
      name: "remote-assignments-tear",
      state: spec.graphState,
      revision: spec.revision,
      settings: ConstellationSettings.make({}),
      tasks: [
        Task.make({
          id: worker.taskId,
          title: "Remote worker task",
          brief: "Do the work",
          deps: [],
          kind: "task",
          revision: 0,
          canceled: false,
        }),
      ],
      attempts: [makeAttempt(spec, repoPath, worker)],
      pendingNotifications: [],
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    }),
    attemptId: worker.attemptId,
    repoPath,
  });

const seedWorkerSession = (id: SessionId) =>
  DomainEvent.cases.SessionCreated.make({
    session: AgentSession.make({
      id,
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
  readonly pausedStarts: () => number;
  /** Set once the host scope closed; later steps only observe. */
  readonly shut: { done: boolean };
  /** Completed once the last worker's token write lands, just before its registration. */
  readonly lastToken: { reached: Deferred.Deferred<void> | undefined; pad: number };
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

/** The real tokens, with the last worker's continueWorker announcing that its registration is next. */
const signalingTokens = (filename: string, lastToken: App["lastToken"]) =>
  Layer.effect(
    McpTokens,
    Effect.gen(function* () {
      const real = yield* McpTokens;

      // The pad shifts where the registration's op-budget yields fall.
      const announce = (reached: Deferred.Deferred<void>) =>
        Deferred.succeed(reached, undefined).pipe(
          Effect.andThen(Effect.forEach(range(lastToken.pad), () => Effect.void))
        );

      return McpTokens.of({
        ...real,
        continueWorker: (sessionId, constellationId, attemptId) =>
          real
            .continueWorker(sessionId, constellationId, attemptId)
            .pipe(
              Effect.tap(() =>
                sessionId === LAST.sessionId && lastToken.reached !== undefined
                  ? announce(lastToken.reached)
                  : Effect.void
              )
            ),
      });
    })
  ).pipe(Layer.provide(McpTokens.layer(filename)));

/** Starts the last worker and closes the host scope `yields` quanta into its registration. */
const shutdownDuringStart = (app: App, yields: number, pad: number) =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>();
    app.lastToken.reached = reached;
    app.lastToken.pad = pad;

    const fiber = yield* Effect.forkChild(
      app.assignments.set(makeAssignment(SNAPSHOTS[0]!, app.repoPath, LAST))
    );

    yield* Effect.raceFirst(Deferred.await(reached), Fiber.await(fiber));

    for (let i = 0; i < yields; i++) yield* Effect.yieldNow;
    app.shut.done = true;
    yield* Scope.close(app.scope, Exit.void);
    yield* Fiber.await(fiber);
  });

/** Carries one action out on the daemon. */
const actOn = async (app: App, action: Act): Promise<Reply> => {
  if (action.op === "set") {
    const spec = SNAPSHOTS.find((s) => s.revision === action.revision)!;
    await app.scheduler.run(app.assignments.set(makeAssignment(spec, app.repoPath)));

    return { op: "set", revision: action.revision, ok: true };
  }

  // A dropped owner request: the write may land, the worker start is cut off part way.
  if (action.op === "interruptedSet") {
    const spec = SNAPSHOTS.find((s) => s.revision === action.revision)!;

    await app.scheduler.run(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          app.assignments.set(makeAssignment(spec, app.repoPath))
        );

        for (let i = 0; i < action.yields; i++) yield* Effect.yieldNow;
        yield* Fiber.interrupt(fiber);
      })
    );

    return { op: "interruptedSet", revision: action.revision };
  }

  if (action.op === "shutdownDuringStart") {
    await app.scheduler.run(shutdownDuringStart(app, action.yields, action.pad));

    return { op: "shutdownDuringStart", yields: action.yields, pad: action.pad };
  }

  if (action.op === "resumeWorking") {
    await app.scheduler.run(app.assignments.resumeWorking());

    return { op: "resumeWorking", ok: true };
  }

  if (action.op === "claimed") {
    await app.scheduler.run(queueClaim(app, ++app.claims.count));

    return { op: "claimed", ok: true };
  }

  if (action.op === "archive") {
    await app.scheduler.run(
      app.store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.SessionStateChanged.make({
              sessionId: WORKER_SESSION,
              state: "archived",
              reason: null,
            }),
          ]),
      })
    );

    return { op: "archive" };
  }

  const restarted = await app.scheduler.run(app.workers.restartStartup!(CID, ATTEMPT_ID));

  return { op: "restartStartup", ok: true, restarted };
};

const shutReply = (action: Act): Reply =>
  Match.value(action).pipe(
    Match.discriminatorsExhaustive("op")({
      set: (a): Reply => ({ op: "set", revision: a.revision, ok: false }),
      interruptedSet: (a): Reply => ({ op: "interruptedSet", revision: a.revision }),
      shutdownDuringStart: (a): Reply => ({
        op: "shutdownDuringStart",
        yields: a.yields,
        pad: a.pad,
      }),
      resumeWorking: (): Reply => ({ op: "resumeWorking", ok: false }),
      claimed: (): Reply => ({ op: "claimed", ok: false }),
      restartStartup: (): Reply => ({ op: "restartStartup", ok: false, restarted: false }),
      archive: (): Reply => ({ op: "archive" }),
    })
  );

const daemon = host<App, Act, Reply, Snap>({
  async open(ctx) {
    const scheduler = new EffectStepScheduler({ epochMs: EPOCH_MS });
    const lastToken: App["lastToken"] = { reached: undefined, pad: 0 };
    const scope = Scope.makeUnsafe();
    const repoPath = ctx.dataDir;
    let activeHolds = 0;
    let peakHolds = 0;
    let pausedStarts = 0;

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
      signalingTokens(join(ctx.dataDir, "tokens.sqlite"), lastToken),
      Layer.succeed(HostResources)(resources),
      Layer.succeed(ConstellationOwner)(WORKER_HOST),
      Layer.mock(ConstellationWorktrees)({ cleanup: () => Effect.succeed([]) })
    ).pipe(Layer.provideMerge(scheduler.layer));

    const launch = (assignment: RemoteWorkerAssignment) =>
      Effect.sync(() => {
        if (assignment.graph.state === "paused") pausedStarts++;
      });

    const workersLayer = remoteWorkingAttemptsLayer({
      prepare: () => Effect.die("unused"),
      start: launch,
      resume: launch,
      failed: () => Effect.void,
    }).pipe(Layer.provideMerge(baseLayer));

    const fullLayer = RemoteAssignments.layer.pipe(Layer.provideMerge(workersLayer));
    const built = await scheduler.runNow(Layer.buildWithScope(fullLayer, scope));
    const store = Context.get(built, EventStore);

    await scheduler.runNow(
      store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([seedWorkerSession(WORKER_SESSION), seedWorkerSession(LAST.sessionId)]),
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
      pausedStarts: () => pausedStarts,
      shut: { done: false },
      lastToken,
    };
  },
  scheduler: (app) => app.scheduler,
  async act(app, action) {
    try {
      return await actOn(app, action);
    } catch (error) {
      // An act in the same step as a shutdown finds its storage closed under it.
      if (!app.shut.done) throw error;

      return shutReply(action);
    }
  },
  async observe(app) {
    const admission = {
      hasAdmission: hasWorkerAdmission(app.store, WORKER_SESSION),
      liveAdmission: hasLiveWorkerAdmission(app.store, WORKER_SESSION),
      working: remoteWorkerProbe(app.store, ATTEMPT_ID),
      lastPublished:
        hasLiveWorkerAdmission(app.store, LAST.sessionId) ||
        remoteWorkerProbe(app.store, LAST.attemptId) !== null,
    };

    // A closed host's storage is gone; only what it left published still matters.
    if (app.shut.done)
      return {
        storedRevision: null,
        storedState: null,
        storedGraphState: null,
        activeHolds: app.getHolds().active,
        peakHolds: app.getHolds().peak,
        ...admission,
        resetEligible: null,
        pausedStarts: app.pausedStarts(),
        claimed: false,
        archived: false,
        ends: 0,
      };

    const stored = await app.scheduler.run(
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
      ...admission,
      resetEligible: resetAdmissionOf(app.store, WORKER_SESSION)?.eligible ?? null,
      pausedStarts: app.pausedStarts(),
      claimed: (await app.scheduler.run(app.storage.claimedAttempts.pipe(Effect.orDie))).has(
        ATTEMPT_ID
      ),
      archived:
        (await app.scheduler.run(app.store.model)).sessions.get(WORKER_SESSION)?.session.state ===
        "archived",
      ends: (await app.scheduler.run(app.storage.packets.pipe(Effect.orDie))).filter(
        ({ ended }) => ended !== undefined
      ).length,
    };
  },
  async close(app) {
    await app.scheduler.runNow(Scope.close(app.scope, Exit.void));
  },
});

interface State {
  maxRevision: number;
  /** Highest revision any set tried, interrupted ones included. */
  maxTried: number;
  /** An interrupted set may have stored an Attempt it never started or stopped; a later set retries it. */
  unstarted: boolean;
  /** The step of the last interrupted set; only a set sent in a later step retries it. */
  interruptedStep: number;
  /** The host scope closed; the trial ends after checking what it left. */
  shutdown: boolean;
}

const checkShutdown = (snap: Snap) => {
  assert(
    !snap.liveAdmission && snap.working === null && !snap.lastPublished,
    "published-admission-has-live-scope",
    `the host closed, yet left liveAdmission=${String(snap.liveAdmission)} working=${JSON.stringify(snap.working)} lastPublished=${String(snap.lastPublished)}`
  );
  assert(
    snap.activeHolds === 0,
    "every-forked-scope-closes",
    `expected 0 holds once the host closed, got ${snap.activeHolds}`
  );
};

const checkRevisionMonotonic = (snap: Snap, maxRevision: number) => {
  if (maxRevision <= 0) return;

  assert(
    snap.storedRevision !== null && snap.storedRevision >= maxRevision,
    "stored-revision-never-decreases",
    `expected stored revision >= ${maxRevision}, observed ${String(snap.storedRevision)}`
  );
};

/** An archived worker gives its slot back, and the Lead's Host hears of it once (ENG-1263). */
const checkArchived = (snap: Snap, unstarted: boolean) => {
  assert(snap.ends <= 1, "an-end-is-reported-once", `observed ${snap.ends} queued ends`);

  if (!snap.archived) return;
  assert(
    snap.activeHolds === 0 && snap.working === null,
    "archived-worker-holds-no-slot",
    `archived, yet holds=${snap.activeHolds} working=${JSON.stringify(snap.working)}`
  );

  if (
    (snap.storedState === "working" || snap.storedState === "blocked") &&
    !snap.claimed &&
    !unstarted
  )
    assert(
      snap.ends === 1,
      "archived-worker-is-reported",
      `expected one queued end for the stored ${snap.storedState} Attempt, got ${snap.ends}`
    );
};

const checkWorkerAdmissions = (snap: Snap, unstarted: boolean) => {
  assert(
    snap.peakHolds <= 1 && snap.activeHolds <= 1,
    "at-most-one-worker-admission",
    `observed activeHolds=${snap.activeHolds}, peakHolds=${snap.peakHolds}`
  );

  if (snap.claimed || (snap.storedState === "accepted" && !unstarted)) {
    assert(
      snap.activeHolds === 0 && !snap.hasAdmission,
      "every-forked-scope-closes",
      `expected 0 holds and no admission once claimed or accepted, got holds=${snap.activeHolds} hasAdmission=${String(snap.hasAdmission)}`
    );
  }

  if (
    (snap.storedState === "working" || snap.storedState === "blocked") &&
    !snap.claimed &&
    !snap.archived &&
    !unstarted
  ) {
    assert(
      snap.hasAdmission,
      "unclaimed-assignment-holds-admission",
      `expected an admission for the stored ${snap.storedState} Attempt, got none`
    );
  }

  if (snap.working !== null)
    assert(
      snap.working.scopeOpen && snap.working.workerBegun,
      "published-working-has-live-worker",
      `published working entry without a live scope and worker: ${JSON.stringify(snap.working)}`
    );

  if (snap.liveAdmission)
    assert(
      snap.working?.scopeOpen === true,
      "published-admission-has-live-scope",
      `live admission published without an open working scope: ${JSON.stringify(snap.working)}`
    );

  if (snap.storedGraphState === "paused" && snap.hasAdmission) {
    assert(
      // A retired admission answers no reset at all.
      snap.resetEligible === false || (snap.archived && snap.resetEligible === null),
      "paused-withdraws-reset-eligibility",
      `expected resetEligible=false while paused, got ${String(snap.resetEligible)}`
    );
  }
};

export default test<Act, State, { daemon: typeof daemon }>({
  id: "remote-worker-assignments",
  maxSteps: MAX_STEPS,
  concurrency: 2,
  hosts: { daemon },
  state: () => ({
    maxRevision: 0,
    maxTried: 0,
    unstarted: false,
    interruptedStep: 0,
    shutdown: false,
  }),
  choices(w): Choice<Act>[] {
    if (w.state.shutdown) return [];

    const items: Choice<Act>[] = [
      choice<Act>({ op: "resumeWorking" }, 2),
      choice<Act>({ op: "claimed" }, 2),
      choice<Act>({ op: "restartStartup" }, 2),
      choice<Act>({ op: "archive" }),
    ];

    for (const spec of SNAPSHOTS) {
      items.push(choice<Act>({ op: "set", revision: spec.revision }, 3));

      // Up to past the publish of `working`, so an interrupt lands in each step of a start.
      for (const yields of INTERRUPT_YIELDS)
        items.push(choice<Act>({ op: "interruptedSet", revision: spec.revision, yields }));
    }

    // Only in the last step, so a shutdown never cuts a trial's exploration short.
    if (w.step >= MAX_STEPS)
      for (const yields of SHUTDOWN_YIELDS)
        for (const pad of range(4))
          items.push(choice<Act>({ op: "shutdownDuringStart", yields, pad }));

    return items;
  },
  act(w, action) {
    w.hosts.daemon.send(action);
  },
  reply(w, sent, rawReply) {
    const reply = decodeReply(rawReply);

    if (reply.op === "set" && reply.ok && reply.revision > w.state.maxRevision)
      w.state.maxRevision = reply.revision;

    if (reply.op === "shutdownDuringStart") w.state.shutdown = true;

    if (reply.op === "interruptedSet") {
      w.state.maxTried = Math.max(w.state.maxTried, reply.revision);
      w.state.unstarted = true;
      w.state.interruptedStep = Math.max(w.state.interruptedStep, sent.step);
    }

    // resumeWorking restarts working Attempts but never stops an accepted one, so only a set retries.
    const retries = reply.op === "set" && reply.revision >= w.state.maxTried;

    if (retries && sent.step > w.state.interruptedStep) w.state.unstarted = false;
  },
  check(w) {
    const snap = w.snapshots.daemon;
    assert(
      snap.pausedStarts === 0,
      "pause-holds-worker-starts",
      `started ${snap.pausedStarts} times under a paused mirror`
    );

    if (w.state.shutdown) {
      checkShutdown(snap);

      return;
    }

    checkRevisionMonotonic(snap, w.state.maxRevision);
    checkWorkerAdmissions(snap, w.state.unstarted);
    checkArchived(snap, w.state.unstarted);
  },
});

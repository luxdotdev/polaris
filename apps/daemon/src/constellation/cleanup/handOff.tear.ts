import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { A, CID, draft, HOST, planned, task } from "../../engine/constellation.testing.ts";
import { DomainEvent, SessionId, type SessionState } from "@polaris/protocol";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Predicate,
  Schema,
  Scope,
  Semaphore,
} from "effect";
import { ACTIVE_STATES } from "../../store/commitFences.ts";
import { EventStore } from "../../store/EventStore.ts";
import { session, workspace } from "../../store/worktreeFence.testing.ts";
import { pathLocks, type PathLocks } from "../pathLocks.ts";
import { TransferStorage } from "../transfers/storage.ts";
import { transferError } from "../worktrees.ts";
import { waitBriefly } from "./background.ts";
import { CleanupLimits } from "./deadline.ts";
import { type InspectInput, isGone } from "./inspect.ts";
import { placementMarks } from "./marks.ts";
import type { OccupancySource } from "./occupancy.ts";
import { presenceAt } from "./presence.ts";
import { removeFenced } from "./removal.ts";
import { place, prepared } from "./repo.testing.ts";
import type { CleanupResult } from "./reports.ts";
import { LeftoverGit, resumeRemovals } from "./resume.ts";

const INSIDE = SessionId.make("inside");

const BRANCH = "polaris/a";

/** An Accept's wait, and gits shorter and much longer than it, in virtual milliseconds. */
const WAIT_MS = 10;

const GIT_MS = [2, 50, 500];

/** A git sleeps this long at a time, so the clock can't run through it before others get a turn. */
const SLICE_MS = 10;

/** What a cleanup spends on its other worktrees before this one, holding no lock on it. */
const OTHERS_MS = [5, 60];

/** More than an Accept's wait, for the clocks of a concurrent round, and far less than a long git. */
const LONGEST_WAIT_MS = 100;

type Act =
  | { readonly op: "accept"; readonly gitMs: number; readonly othersMs: number }
  | { readonly op: "restart" }
  | { readonly op: "start" }
  | { readonly op: "end" }
  | { readonly op: "place" }
  /** The user makes the worktree again by hand, which records no placement. */
  | { readonly op: "recreate" }
  /** The directory the worktree is in can't be searched, or can again. */
  | { readonly op: "close" }
  | { readonly op: "open" }
  | { readonly op: "pass"; readonly ms: number };

const ReplySchema = Schema.Struct({ op: Schema.String, ok: Schema.Boolean });

type Reply = typeof ReplySchema.Type;

interface Seen {
  /** Turns started, or placements made, in the worktree while a git was deleting it. */
  readonly intruders: number;
  /** Gits that began to delete the worktree with no open placement marked as being removed. */
  readonly unmarked: number;
  /** Placements left open, at the worktree's path, by the cleanup that removed it. */
  readonly missed: number;
  /** Times a worktree on disk was recorded as gone. */
  readonly lost: number;
  readonly longestWait: number;
}

/** One Daemon process: what it holds in memory, gone at a restart. */
interface Daemon {
  readonly scope: Scope.Closeable;
  readonly store: EventStore["Service"];
  readonly storage: TransferStorage["Service"];
  readonly locks: PathLocks;
  /** Done when it is killed: from then on it writes nothing and answers nobody. */
  readonly killed: Deferred.Deferred<void>;
}

interface App {
  readonly scheduler: EffectStepScheduler;
  readonly dir: string;
  readonly tree: string;
  /** The gits deleting the worktree, which outlive the Daemon that ran them. */
  readonly gits: Set<Deferred.Deferred<void>>;
  readonly seen: { -readonly [K in keyof Seen]: number };
  /** Whether the worktree is on disk, however its directory reads. */
  exists: boolean;
  /** Whether git lists the worktree, and whether its directory is closed. */
  registered: boolean;
  closed: boolean;
  placed: number;
  readonly daemons: Array<Daemon>;
  /** The Daemon's lock file: one opens at a time. */
  readonly opening: Semaphore.Semaphore;
}

const current = (app: App) => app.daemons.at(-1)!;

const open = (app: App) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();

    const built = yield* Layer.buildWithScope(
      Layer.mergeAll(
        EventStore.layerSqlite(join(app.dir, "state.sqlite")),
        TransferStorage.layer(join(app.dir, "transfers.sqlite"))
      ).pipe(Layer.provideMerge(app.scheduler.layer)),
      scope
    );

    const killed = Deferred.makeUnsafe<void>();
    const stored = Context.get(built, TransferStorage);

    const daemon: Daemon = {
      scope,
      store: Context.get(built, EventStore),
      storage: {
        ...stored,
        put: (...args) =>
          Effect.suspend(() =>
            Deferred.isDoneUnsafe(killed) ? Effect.never : stored.put(...args)
          ),
      },
      locks: pathLocks(),
      killed,
    };

    return daemon;
  });

const isActive = (daemon: Daemon) =>
  Effect.map(daemon.store.model, (model) =>
    ACTIVE_STATES.has(model.sessions.get(INSIDE)?.session.state ?? "idle")
  );

const intrude = (app: App) =>
  Effect.sync(() => {
    if (app.gits.size > 0) app.seen.intruders++;
  });

const setClosed = (app: App, closed: boolean) => {
  app.closed = closed;
  chmodSync(dirname(app.tree), closed ? 0o000 : 0o755);
};

/** Changes the worktree on disk through a closed directory too. */
const onDisk = (app: App, change: () => void) => {
  const { closed } = app;
  setClosed(app, false);
  change();
  app.exists = existsSync(app.tree);
  setClosed(app, closed);
};

/** The open placements, read by a Daemon that is still alive: a dead one goes no further. */
const openPlacements = (daemon: Daemon) =>
  daemon.storage.placements.pipe(
    Effect.orDie,
    Effect.flatMap((all) =>
      Deferred.isDoneUnsafe(daemon.killed)
        ? Effect.never
        : Effect.succeed(all.filter((p) => !p.removed))
    )
  );

/** A `git worktree remove`: a process of its own, which no Daemon's end stops. */
const git = (app: App, daemon: Daemon, ms: number) =>
  Effect.gen(function* () {
    if (!(yield* openPlacements(daemon)).some((p) => p.cleaning === "removing"))
      app.seen.unmarked++;

    const done = Deferred.makeUnsafe<void>();
    app.gits.add(done);

    yield* Effect.gen(function* () {
      for (let at = 0; at < ms; at += SLICE_MS) yield* Effect.sleep(Math.min(SLICE_MS, ms - at));
    }).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          app.gits.delete(done);
          app.registered = false;
          onDisk(app, () => rmSync(app.tree, { recursive: true, force: true }));

          return Deferred.succeed(done, undefined);
        })
      ),
      Effect.forkDetach
    );
    yield* Deferred.await(done);
  });

const whileRemoving =
  (daemon: Daemon): OccupancySource["whileRemoving"] =>
  (worktree, removal) =>
    daemon.store
      .whileRemoving(worktree, removal)
      .pipe(
        Effect.mapError((error) =>
          Predicate.isTagged(error, "ServiceError")
            ? transferError("E-STORE", error.message)
            : error
        )
      );

const occupancyIn = (daemon: Daemon): OccupancySource["read"] =>
  Effect.map(isActive(daemon), (active) => ({
    hostId: HOST,
    occupied: () => (active ? "a Turn runs in it" : null),
  }));

const result = (app: App, removed: boolean): CleanupResult => ({
  taskId: "A",
  worktree: app.tree,
  removed,
  reason: null,
});

const { graph } = planned([task(A)]);

/** What the cleanup's look reads: the records, and the registry as git lists it. */
const inspected = (app: App): InspectInput => ({
  attempt: draft(A, "a1", INSIDE),
  prepared: prepared("/repo", app.tree, BRANCH),
  graph,
  hostId: HOST,
  leadPath: "/lead",
  mergedRef: "main",
  registryPath: (path) => path,
  deviceOf: async () => statSync(dirname(app.tree)).dev,
});

/** Git calls a worktree prunable when it can't read it, as much as when it is gone. */
const registry = (app: App) =>
  app.registered
    ? [
        {
          info: { path: app.tree, branch: BRANCH, head: "head", isMain: false },
          prunable: !existsSync(app.tree),
        },
      ]
    : [];

/** The cleanup's own look, fence, marks and lock, and the wait an Accept gives them. */
const accept = (app: App, daemon: Daemon, gitMs: number, othersMs: number) =>
  Effect.gen(function* () {
    const began = yield* Clock.currentTimeMillis;
    const read = occupancyIn(daemon);
    const marks = placementMarks(daemon.storage);

    // Only an open placement makes its worktree a candidate.
    if ((yield* openPlacements(daemon)).length === 0) return;

    const removed = daemon.locks.tryHold(
      app.tree,
      Effect.gen(function* () {
        const presence = presenceAt(app.tree);
        const existed = app.exists;

        if (presence === "absent") {
          if (yield* Effect.promise(() => isGone(inspected(app), registry(app)))) {
            yield* marks.tryMark([app.tree], "removed");

            if (existed) app.seen.lost++;
          }

          return;
        }

        if (presence !== "present") return;

        yield* removeFenced({
          marks,
          occupancy: {
            read,
            readLast: read,
            whileRemoving: whileRemoving(daemon),
          },
          worktree: app.tree,
          removal: Effect.as(git(app, daemon, gitMs), result(app, true)),
          onRemoved: Effect.gen(function* () {
            if ((yield* openPlacements(daemon)).length > 0) app.seen.missed++;
          }),
          kept: () => result(app, false),
        });
      })
    );

    const cleaned = marks
      .tryMark([app.tree], "pending")
      .pipe(Effect.andThen(Effect.sleep(othersMs)), Effect.andThen(removed));

    yield* waitBriefly(cleaned, daemon.scope);
    const waited = (yield* Clock.currentTimeMillis) - began;
    app.seen.longestWait = Math.max(app.seen.longestWait, waited);
  });

const enter = (daemon: Daemon, state: SessionState) =>
  daemon.store.commit({
    commandId: null,
    decide: () =>
      Effect.sync(() =>
        Deferred.isDoneUnsafe(daemon.killed)
          ? []
          : [DomainEvent.cases.SessionStateChanged.make({ sessionId: INSIDE, state, reason: null })]
      ),
  });

/** Steps with no fiber able to go on, in which everything already begun finishes. */
const IDLE_STEPS = 20;

const idle = Effect.gen(function* () {
  for (let i = 0; i < IDLE_STEPS; i++) yield* Effect.promise(() => Promise.resolve());
});

/** The last Daemon stops dead, its git runs on, and the next one starts. */
const restart = (app: App) =>
  Effect.gen(function* () {
    yield* Deferred.succeed(current(app).killed, undefined);
    // A commit it had begun lands before it dies.
    yield* idle;
    const daemon = yield* open(app);
    yield* resumeRemovals(
      daemon.storage,
      (worktree, removal) => daemon.locks.hold(worktree, whileRemoving(daemon)(worktree, removal)),
      daemon.scope
    ).pipe(
      Effect.provideService(LeftoverGit, () =>
        Effect.suspend(() =>
          Effect.forEach([...app.gits], (done) => Deferred.await(done), { discard: true })
        )
      )
    );
    app.daemons.push(daemon);
  }).pipe((next) => app.opening.withPermit(next));

const makeWorktree = (app: App) => {
  if (app.closed) return;
  onDisk(app, () => mkdirSync(app.tree, { recursive: true }));
  app.registered = true;
};

/** As `prepare` does: a record of its own first, then the worktree, which a closed directory refuses. */
const makePlacement = (app: App, daemon: Daemon) =>
  place(CID, prepared("/repo", app.tree, BRANCH), `A${++app.placed}`).pipe(
    Effect.provideService(TransferStorage, daemon.storage),
    Effect.andThen(Effect.sync(() => makeWorktree(app)))
  );

/** Lets virtual time pass, to the next timer, whenever everything else waits. */
const clock = (app: App) =>
  Effect.andThen(
    idle,
    Effect.sync(() => app.scheduler.advanceToNextSleep())
  ).pipe(Effect.forever);

const effectOf = (app: App, action: Act): Effect.Effect<unknown, unknown> => {
  const daemon = current(app);

  switch (action.op) {
    case "accept":
      return accept(app, daemon, action.gitMs, action.othersMs).pipe(
        Effect.provideService(CleanupLimits, {
          checkMs: 1_000,
          removeMs: 1_000,
          timeouts: 3,
          waitMs: WAIT_MS,
        })
      );
    case "restart":
      return restart(app);
    case "start":
      return Effect.andThen(enter(daemon, "starting"), intrude(app));
    case "end":
      return enter(daemon, "idle");
    case "place":
      return daemon.locks.hold(app.tree, Effect.andThen(intrude(app), makePlacement(app, daemon)));
    case "recreate":
      return Effect.sync(() => {
        if (app.gits.size === 0) makeWorktree(app);
      });
    case "close":
      return Effect.sync(() => setClosed(app, true));
    case "open":
      return Effect.sync(() => setClosed(app, false));
    case "pass":
      return Effect.sleep(action.ms);
  }
};

const daemon = host<App, Act, Reply, Seen>({
  async open(ctx) {
    const scheduler = new EffectStepScheduler();
    const tree = join(realpathSync.native(ctx.dataDir), "trees", "tree");

    // A trial may be given an earlier one's directory, whose placements would come back.
    for (const name of readdirSync(ctx.dataDir))
      rmSync(join(ctx.dataDir, name), { recursive: true, force: true });
    mkdirSync(tree, { recursive: true });

    const app: App = {
      scheduler,
      dir: ctx.dataDir,
      tree,
      gits: new Set(),
      seen: { intruders: 0, unmarked: 0, missed: 0, lost: 0, longestWait: 0 },
      exists: true,
      registered: true,
      closed: false,
      placed: 0,
      daemons: [],
      opening: Semaphore.makeUnsafe(1),
    };

    await scheduler.runNow(
      Effect.gen(function* () {
        const first = yield* open(app);
        app.daemons.push(first);
        yield* first.store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
              DomainEvent.cases.SessionCreated.make({ session: session(INSIDE, tree) }),
            ]),
        });
        yield* makePlacement(app, first);
      })
    );

    return app;
  },
  scheduler: (app) => app.scheduler,
  async act(app, action) {
    const { killed } = current(app);
    const done = Effect.exit(effectOf(app, action));

    // A killed Daemon's callers lose their connection; a restart is not one of them.
    const answered =
      action.op === "restart"
        ? done
        : Effect.raceFirst(done, Effect.as(Deferred.await(killed), Exit.void));

    const exit = await app.scheduler.run(Effect.raceFirst(answered, clock(app)));

    return { op: action.op, ok: Exit.isSuccess(exit) };
  },
  observe: async (app) => ({ ...app.seen }),
  async close(app) {
    setClosed(app, false);
    await app.scheduler.runNow(
      Effect.forEach(app.daemons, (d) => Effect.forkDetach(Scope.close(d.scope, Exit.void)), {
        discard: true,
      })
    );
  },
});

export default test<Act, Record<string, never>, { daemon: typeof daemon }>({
  id: "worktree-cleanup-hand-off",
  maxSteps: 8,
  concurrency: 3,
  hosts: { daemon },
  state: () => ({}),
  choices: (): Choice<Act>[] => [
    ...GIT_MS.flatMap((gitMs) =>
      OTHERS_MS.map((othersMs) => choice<Act>({ op: "accept", gitMs, othersMs }, 2))
    ),
    choice<Act>({ op: "recreate" }, 3),
    choice<Act>({ op: "restart" }, 3),
    choice<Act>({ op: "start" }, 5),
    choice<Act>({ op: "end" }, 5),
    choice<Act>({ op: "place" }, 3),
    choice<Act>({ op: "close" }, 2),
    choice<Act>({ op: "open" }, 2),
    choice<Act>({ op: "pass", ms: 5 }),
    choice<Act>({ op: "pass", ms: 100 }),
  ],
  act(w, action) {
    w.hosts.daemon.send(action);
  },
  reply(_w, sent, raw) {
    const reply = Schema.decodeUnknownSync(ReplySchema)(raw);
    assert(reply.ok, "every-action-finishes", `${sent.action.op} failed`);
  },
  check(w) {
    const { intruders, unmarked, missed, lost, longestWait } = w.snapshots.daemon;
    assert(
      intruders === 0,
      "nothing-starts-in-a-worktree-being-removed",
      `${intruders} starts or placements landed in a worktree git was deleting`
    );
    assert(
      unmarked === 0,
      "no-removal-without-its-mark-on-disk",
      `${unmarked} gits began with no open placement marked as being removed`
    );
    assert(
      missed === 0,
      "a-removal-ends-every-placement-there",
      `${missed} removals left a placement open`
    );
    assert(
      lost === 0,
      "a-worktree-on-disk-is-never-recorded-as-gone",
      `${lost} worktrees still on disk were recorded as gone`
    );
    assert(
      longestWait <= LONGEST_WAIT_MS,
      "accept-answers-within-its-wait",
      `an Accept waited ${longestWait} ms`
    );
  },
});

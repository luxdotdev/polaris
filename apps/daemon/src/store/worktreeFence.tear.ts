import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DomainEvent, SessionId, type SessionState } from "@polaris/protocol";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { Context, Effect, Exit, Fiber, Layer, Schema, Scope } from "effect";
import { EventStore } from "./EventStore.ts";
import { ACTIVE_STATES } from "./commitFences.ts";
import { session, workspace } from "./worktreeFence.testing.ts";

const INSIDE = SessionId.make("inside");

const OUTSIDE = SessionId.make("outside");

/** Steps before a removal or a start begins, or before an interrupt; a commit takes about five. */
const YIELDS = [0, 1, 2, 4, 8, 16];

/** Fiber steps beside the store's writer before a removal begins, to land it inside a commit. */
const QUANTA = [2, 5, 10, 15, 20, 30, 45, 60];

/** Steps git takes: more than a late start and its commit, so any start that can go on overtakes it. */
const GIT_YIELDS = 100;

type Act =
  | { readonly op: "remove"; readonly yields: number }
  | { readonly op: "removeMidCommit"; readonly quanta: number }
  | { readonly op: "interruptedRemove"; readonly yields: number }
  | { readonly op: "removeAroundOutsideStart" }
  | { readonly op: "start"; readonly yields: number }
  | { readonly op: "interruptedStart"; readonly yields: number }
  | { readonly op: "end" };

const ReplySchema = Schema.Struct({ op: Schema.String, ok: Schema.Boolean });

type Reply = typeof ReplySchema.Type;

interface Snap {
  /** Removals after which a session had become active in the worktree since the last read. */
  readonly lostWorktrees: number;
  readonly removed: number;
  readonly kept: number;
}

interface App {
  readonly scheduler: EffectStepScheduler;
  readonly scope: Scope.Closeable;
  readonly store: EventStore["Service"];
  readonly tree: string;
  readonly seen: { lostWorktrees: number; removed: number; kept: number };
}

const enter = (app: App, sessionId: SessionId, state: SessionState) =>
  app.store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.SessionStateChanged.make({ sessionId, state, reason: null }),
      ]),
  });

const active = (app: App) =>
  Effect.map(app.store.model, (model) =>
    ACTIVE_STATES.has(model.sessions.get(INSIDE)?.session.state ?? "idle")
  );

/** The cleanup's last steps: read who is there, keep the worktree or let git remove it. */
const remove = (app: App, git: Effect.Effect<unknown, unknown>) =>
  app.store.whileRemoving(
    app.tree,
    Effect.gen(function* () {
      if (yield* active(app)) {
        app.seen.kept++;

        return;
      }

      yield* git;
      app.seen.removed++;

      if (yield* active(app)) app.seen.lostWorktrees++;
    })
  );

/** Waits on microtasks, which the scheduler runs only once no fiber can go on: a commit gets its turn. */
const steps = (n: number) =>
  Effect.gen(function* () {
    for (let i = 0; i < n; i++) yield* Effect.promise(() => Promise.resolve());
  });

const quanta = (n: number) =>
  Effect.gen(function* () {
    for (let i = 0; i < n; i++) yield* Effect.yieldNow;
  });

const interrupted = <A, E>(effect: Effect.Effect<A, E>, yields: number) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    yield* steps(yields);
    yield* Fiber.interrupt(fiber);
  });

const effectOf = (app: App, action: Act): Effect.Effect<unknown, unknown> => {
  switch (action.op) {
    case "remove":
      return Effect.andThen(steps(action.yields), remove(app, steps(GIT_YIELDS)));
    case "removeMidCommit":
      // The writer starts on a microtask, so fiber steps count only after one.
      return steps(1).pipe(
        Effect.andThen(quanta(action.quanta)),
        Effect.andThen(remove(app, steps(GIT_YIELDS)))
      );
    case "interruptedRemove":
      return interrupted(remove(app, Effect.never), action.yields);
    case "removeAroundOutsideStart":
      // Stalls, failing the trial, if a start elsewhere waits for the fence.
      return remove(app, enter(app, OUTSIDE, "starting"));
    case "start":
      return Effect.andThen(steps(action.yields), enter(app, INSIDE, "starting"));
    case "interruptedStart":
      return interrupted(enter(app, INSIDE, "starting"), action.yields);
    case "end":
      return enter(app, INSIDE, "idle");
  }
};

const daemon = host<App, Act, Reply, Snap>({
  async open(ctx) {
    const scheduler = new EffectStepScheduler();
    const scope = Scope.makeUnsafe();
    const tree = join(ctx.dataDir, "tree");
    mkdirSync(tree, { recursive: true });

    const built = await scheduler.runNow(
      Layer.buildWithScope(
        EventStore.layerSqlite(":memory:").pipe(Layer.provideMerge(scheduler.layer)),
        scope
      )
    );

    const store = Context.get(built, EventStore);

    await scheduler.runNow(
      store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
            DomainEvent.cases.SessionCreated.make({ session: session(INSIDE, tree) }),
            DomainEvent.cases.SessionCreated.make({ session: session(OUTSIDE, ctx.dataDir) }),
          ]),
      })
    );

    return { scheduler, scope, store, tree, seen: { lostWorktrees: 0, removed: 0, kept: 0 } };
  },
  scheduler: (app) => app.scheduler,
  async act(app, action) {
    const exit = await app.scheduler.run(Effect.exit(effectOf(app, action)));

    return { op: action.op, ok: Exit.isSuccess(exit) };
  },
  observe: async (app) => ({ ...app.seen }),
  async close(app) {
    await app.scheduler.runNow(Scope.close(app.scope, Exit.void));
  },
});

export default test<Act, Record<string, never>, { daemon: typeof daemon }>({
  id: "worktree-removal-fence",
  maxSteps: 12,
  concurrency: 3,
  hosts: { daemon },
  state: () => ({}),
  choices: (): Choice<Act>[] => [
    ...YIELDS.flatMap((yields) => [
      choice<Act>({ op: "remove", yields }, 2),
      choice<Act>({ op: "interruptedRemove", yields }),
      choice<Act>({ op: "interruptedStart", yields }),
      choice<Act>({ op: "start", yields }, 2),
    ]),
    ...QUANTA.map((n) => choice<Act>({ op: "removeMidCommit", quanta: n }, 2)),
    choice<Act>({ op: "removeAroundOutsideStart" }, 2),
    choice<Act>({ op: "end" }, 6),
  ],
  act(w, action) {
    w.hosts.daemon.send(action);
  },
  reply(_w, sent, raw) {
    const reply = Schema.decodeUnknownSync(ReplySchema)(raw);
    assert(reply.ok, "every-action-finishes", `${sent.action.op} failed`);
  },
  check(w) {
    const { lostWorktrees } = w.snapshots.daemon;
    assert(
      lostWorktrees === 0,
      "no-turn-starts-in-a-worktree-being-removed",
      `${lostWorktrees} removals took the worktree of a session that had started`
    );
  },
});

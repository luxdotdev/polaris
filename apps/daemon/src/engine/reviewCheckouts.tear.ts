import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  Command,
  CommandId,
  PullRequestRef,
  RepoRef,
  ReviewCheckoutBlocker,
  ReviewCheckoutId,
  ReviewSubject,
  type WorkspaceId,
} from "@polaris/protocol";
import { type Context, Deferred, Effect, Exit, Layer, Schema, Scope } from "effect";
import type { Fetched } from "../git/review/index.ts";
import { CheckoutBlocked, ReviewCheckoutGit, ServiceError } from "../services.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import { engineLayer, fakeEngineParts } from "./testing.ts";

const CHECKOUT_ID = ReviewCheckoutId.make("rc-tear");

const MERGE_BASE = "base-0";

const SUBJECT = ReviewSubject.cases.PullRequest.make({
  pullRequest: new PullRequestRef({
    repo: new RepoRef({ host: "github.com", owner: "acme", name: "app" }),
    number: 7,
  }),
  baseRef: "main",
});

type Env = Engine | EventStore;

type FetchDeferred = Deferred.Deferred<Fetched, CheckoutBlocked | ServiceError>;

type ReviewedDeferred = Deferred.Deferred<void, ServiceError>;

interface App {
  readonly scope: Scope.Closeable;
  readonly services: Context.Context<Env>;
  readonly workspaceId: WorkspaceId;
  readonly nextCommandId: () => CommandId;
  readonly resolveFetch: (head: string) => Promise<boolean>;
  readonly failFetchBlocked: () => Promise<boolean>;
  readonly failFetchService: () => Promise<boolean>;
  readonly editDirty: () => boolean;
  readonly startReviewed: (head: string) => Promise<boolean>;
  readonly finishReviewed: () => Promise<boolean>;
  readonly gitState: () => {
    readonly pendingFetch: boolean;
    readonly pendingReviewed: boolean;
    readonly worktree: boolean;
    readonly dirty: boolean;
    readonly reviewedRef: string | null;
    readonly gitHead: string | null;
  };
}

type Act =
  | { readonly op: "open"; readonly head: string }
  | { readonly op: "reportHead"; readonly head: string }
  | { readonly op: "update"; readonly discardChanges: boolean }
  | { readonly op: "remove" }
  | { readonly op: "editDirty" }
  | { readonly op: "resolveFetch"; readonly head: string }
  | { readonly op: "failFetchBlocked" }
  | { readonly op: "failFetchService" }
  | { readonly op: "startReviewed"; readonly head: string }
  | { readonly op: "finishReviewed" };

const ReplySchema = Schema.Struct({
  accepted: Schema.Boolean,
  sequence: Schema.NullOr(Schema.Number),
  reason: Schema.NullOr(Schema.String),
});

type Reply = typeof ReplySchema.Type;

const decodeReply = Schema.decodeUnknownSync(ReplySchema);

interface Snap {
  readonly state: "absent" | "fetching" | "ready" | "stale" | "blocked" | "removing";
  readonly head: string | null;
  readonly latestHead: string | null;
  readonly blockedDuring: "fetch" | "update" | "remove" | null;
  readonly blockedTag: string | null;
  readonly reviewedHead: string | null;
  readonly pendingFetch: boolean;
  readonly pendingReviewed: boolean;
  readonly worktree: boolean;
  readonly dirty: boolean;
  readonly reviewedRef: string | null;
  /** The commit the fake worktree really has checked out. */
  readonly gitHead: string | null;
}

const runIn = <A, E>(app: App, effect: Effect.Effect<A, E, Env>): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, app.services));

const tick = () =>
  new Promise<void>(function nextTick(resolve) {
    setTimeout(resolve, 0);
  });

const settleApp = async (app: App): Promise<void> => {
  // A trial must reject for Tear to shrink it, so this gives up: 10 s is only a hang guard.
  const deadline = Date.now() + 10_000;
  let stable = 0;
  let lastKey = "";

  // oxlint-disable-next-line polaris/no-capped-poll -- see above
  while (Date.now() < deadline) {
    const model = await runIn(
      app,
      Effect.flatMap(EventStore, (store) => store.model)
    );

    const checkout = model.reviewCheckouts.get(CHECKOUT_ID);
    const git = app.gitState();

    const waiting = git.pendingFetch || git.pendingReviewed;

    const busy = (checkout?.state === "fetching" || checkout?.state === "removing") && !waiting;

    const key = `${model.sequence}:${git.pendingFetch}:${git.pendingReviewed}:${git.worktree}:${git.reviewedRef}`;

    if (!busy && key === lastKey) {
      stable += 1;

      if (stable >= 2) return;
    } else {
      stable = 0;
      lastKey = key;
    }

    await tick();
  }

  throw new Error(`the checkout never settled: ${lastKey}`);
};

const dispatchCmd = (app: App, command: Command): Promise<Reply> =>
  runIn(
    app,
    Effect.flatMap(Engine, (engine) =>
      engine.dispatch({
        commandId: app.nextCommandId(),
        command,
        deviceLabel: "tear",
      })
    ).pipe(
      Effect.map(({ sequence }): Reply => ({
        accepted: true,
        sequence: sequence === null ? null : Number(sequence),
        reason: null,
      })),
      Effect.catchTag("CommandRejected", (error) =>
        Effect.succeed<Reply>({ accepted: false, sequence: null, reason: error.reason })
      ),
      Effect.catchTag("NotFound", (error) =>
        Effect.succeed<Reply>({
          accepted: false,
          sequence: null,
          reason: `not found: ${error.what}`,
        })
      ),
      Effect.catchTag("NotGranted", () =>
        Effect.succeed<Reply>({ accepted: false, sequence: null, reason: "not granted" })
      )
    )
  );

const daemon = host<App, Act, Reply, Snap>({
  open: async (ctx) => {
    const repoPath = join(ctx.dataDir, "repo");
    mkdirSync(join(repoPath, ".git"), { recursive: true });

    let pendingFetch: FetchDeferred | null = null;

    let pendingReviewed: { readonly deferred: ReviewedDeferred; readonly head: string } | null =
      null;

    let worktree = false;
    let dirty = false;
    let reviewedRef: string | null = null;
    let gitHead: string | null = null;
    let cmdSeq = 0;

    const fakeGit = Layer.succeed(ReviewCheckoutGit)({
      fetchPullRequest: () =>
        Effect.gen(function* () {
          const deferred = yield* Deferred.make<Fetched, CheckoutBlocked | ServiceError>();
          pendingFetch = deferred;

          return yield* Deferred.await(deferred).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (pendingFetch === deferred) pendingFetch = null;
              })
            )
          );
        }),
      pinCommits: () => Effect.die(new Error("unused in reviewCheckouts.tear")),
      ensure: (input) =>
        Effect.sync(() => {
          worktree = true;
          dirty = false;
          gitHead = input.head;
        }),
      // As git does, commits past the recorded head count as local ones.
      inspect: (_path, head) =>
        Effect.sync(() => ({
          present: worktree,
          dirtyPaths: dirty ? ["feature.txt"] : [],
          localCommits: worktree && gitHead !== head ? 1 : 0,
        })),
      move: (input) =>
        Effect.sync(() => {
          if (input.discardChanges) dirty = false;
          gitHead = input.head;
        }),
      remove: () =>
        Effect.sync(() => {
          worktree = false;
          gitHead = null;
          dirty = false;
          reviewedRef = null;
        }),
      markReviewed: (input) =>
        Effect.gen(function* () {
          const deferred = yield* Deferred.make<void, ServiceError>();
          const entry = { deferred, head: input.head };
          pendingReviewed = entry;

          yield* Deferred.await(deferred).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (pendingReviewed === entry) pendingReviewed = null;
              })
            )
          );
          reviewedRef = input.head;
        }),
      interdiff: () => Effect.die(new Error("unused in reviewCheckouts.tear")),
    });

    const { driver, fakes } = fakeEngineParts("claude");

    const layer = engineLayer({
      filename: ":memory:",
      fakes,
      drivers: [driver],
      reviewCheckoutGit: fakeGit,
      autoArchiveSettingsPath: join(ctx.dataDir, "auto-archive.json"),
      idleCompactionSettingsPath: join(ctx.dataDir, "idle-compaction.json"),
      suggestedReplySettingsPath: join(ctx.dataDir, "suggested-replies.json"),
    });

    const scope = Effect.runSync(Scope.make());

    const { services, workspaceId } = await Effect.runPromise(
      Effect.gen(function* () {
        const services: Context.Context<Env> = yield* Layer.buildWithScope(layer, scope);

        const workspaceId = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const store = yield* EventStore;
          yield* engine.dispatch({
            commandId: CommandId.make("tear-register-ws"),
            command: Command.cases.RegisterWorkspace.make({ path: repoPath, name: "repo" }),
            deviceLabel: "tear",
          });

          return [...(yield* store.model).workspaces.keys()][0]!;
        }).pipe(Effect.provide(services));

        return { services, workspaceId };
      }).pipe(
        Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void))
      )
    );

    return {
      scope,
      services,
      workspaceId,
      nextCommandId: () => CommandId.make(`tear-${++cmdSeq}`),
      resolveFetch: async (head) => {
        const current = pendingFetch;

        if (current === null) return false;
        pendingFetch = null;

        return Effect.runPromise(Deferred.succeed(current, { head, mergeBase: MERGE_BASE }));
      },
      failFetchBlocked: async () => {
        const current = pendingFetch;

        if (current === null) return false;
        pendingFetch = null;

        return Effect.runPromise(
          Deferred.fail(
            current,
            new CheckoutBlocked({
              blocker: ReviewCheckoutBlocker.cases.FetchFailed.make({ message: "fetch failed" }),
            })
          )
        );
      },
      failFetchService: async () => {
        const current = pendingFetch;

        if (current === null) return false;
        pendingFetch = null;

        return Effect.runPromise(
          Deferred.fail(current, new ServiceError({ service: "git", message: "network reset" }))
        );
      },
      editDirty: () => {
        if (!worktree) return false;
        dirty = true;

        return true;
      },
      startReviewed: async (head) => {
        if (pendingReviewed !== null) return false;

        await Effect.runPromise(
          Effect.flatMap(Engine, (engine) =>
            Effect.forkIn(engine.checkoutReviewed(CHECKOUT_ID, head, MERGE_BASE), scope)
          ).pipe(Effect.provide(services))
        );

        return true;
      },
      finishReviewed: async () => {
        const current = pendingReviewed;

        if (current === null) return false;
        pendingReviewed = null;

        return Effect.runPromise(Deferred.succeed(current.deferred, undefined));
      },
      gitState: () => ({
        pendingFetch: pendingFetch !== null,
        pendingReviewed: pendingReviewed !== null,
        worktree,
        dirty,
        reviewedRef,
        gitHead,
      }),
    };
  },
  act: async (app, action) => {
    switch (action.op) {
      case "open":
        return dispatchCmd(
          app,
          Command.cases.OpenReviewCheckout.make({
            checkoutId: CHECKOUT_ID,
            workspaceId: app.workspaceId,
            subject: SUBJECT,
            head: action.head,
            base: MERGE_BASE,
          })
        );
      case "reportHead":
        return dispatchCmd(
          app,
          Command.cases.ReportReviewHead.make({
            checkoutId: CHECKOUT_ID,
            head: action.head,
            base: MERGE_BASE,
          })
        );
      case "update":
        return dispatchCmd(
          app,
          Command.cases.UpdateReviewCheckout.make({
            checkoutId: CHECKOUT_ID,
            discardChanges: action.discardChanges,
          })
        );
      case "remove":
        return dispatchCmd(
          app,
          Command.cases.RemoveReviewCheckout.make({
            checkoutId: CHECKOUT_ID,
            reason: "user",
          })
        );
      case "editDirty":
        return { accepted: app.editDirty(), sequence: null, reason: null };
      case "resolveFetch":
        return { accepted: await app.resolveFetch(action.head), sequence: null, reason: null };
      case "failFetchBlocked":
        return { accepted: await app.failFetchBlocked(), sequence: null, reason: null };
      case "failFetchService":
        return { accepted: await app.failFetchService(), sequence: null, reason: null };
      case "startReviewed":
        return { accepted: await app.startReviewed(action.head), sequence: null, reason: null };
      case "finishReviewed":
        return { accepted: await app.finishReviewed(), sequence: null, reason: null };
    }
  },
  settle: settleApp,
  observe: async (app) => {
    const model = await runIn(
      app,
      Effect.flatMap(EventStore, (store) => store.model)
    );

    const checkout = model.reviewCheckouts.get(CHECKOUT_ID);
    const git = app.gitState();

    return {
      state: checkout?.state ?? "absent",
      head: checkout?.head ?? null,
      latestHead: checkout?.latestHead ?? null,
      blockedDuring: checkout?.blocked?.during ?? null,
      blockedTag: checkout?.blocked?.blocker._tag ?? null,
      reviewedHead: checkout?.reviewedHead ?? null,
      pendingFetch: git.pendingFetch,
      pendingReviewed: git.pendingReviewed,
      worktree: git.worktree,
      dirty: git.dirty,
      reviewedRef: git.reviewedRef,
      gitHead: git.gitHead,
    };
  },
  close: async (app) => {
    await Effect.runPromise(Scope.close(app.scope, Exit.void));
  },
});

interface ModelState {
  hostHead: number;
  removeRequested: boolean;
  lastOp: "fetch" | "update" | "remove" | null;
  lastOpSeq: number;
}

const checkRemoveOutcome = (snap: Snap) => {
  assert(
    snap.state === "absent" || (snap.state === "blocked" && snap.blockedDuring === "remove"),
    "remove-not-lost",
    `Remove was accepted, but checkout ended in ${snap.state} (blockedDuring=${snap.blockedDuring})`
  );

  if (snap.state === "blocked" && snap.blockedDuring === "remove" && !snap.dirty) {
    assert(
      snap.blockedTag !== "FetchFailed" && snap.blockedTag !== "LocalCommits",
      "no-spurious-remove-block",
      `Clean checkout blocked during remove with ${snap.blockedTag}`
    );
  }
};

const checkBlockedDuring = (snap: Snap, lastOp: ModelState["lastOp"]) => {
  assert(snap.blockedDuring !== null, "blocked-has-during");

  if (lastOp === "remove") {
    expect(snap.blockedDuring, "block-during-matches").toEqual("remove");
  } else if (lastOp === "fetch") {
    expect(snap.blockedDuring, "block-during-matches").toEqual("fetch");
  } else if (lastOp === "update") {
    assert(
      snap.blockedDuring === "update" || snap.blockedDuring === "fetch",
      "block-during-matches",
      `Update blocked with during=${snap.blockedDuring}`
    );
  }
};

export default test<Act, ModelState, { readonly daemon: typeof daemon }>({
  id: "review-checkouts",
  maxSteps: 14,
  concurrency: 2,
  hosts: { daemon },
  state: () => ({ hostHead: 1, removeRequested: false, lastOp: null, lastOpSeq: -1 }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.daemon;
    const out: Choice<Act>[] = [];
    const currentHead = `h${w.state.hostHead}`;

    if (snap.pendingReviewed) {
      out.push(choice<Act>({ op: "finishReviewed" }, 2));
    }

    if (snap.state === "absent") {
      out.push(choice<Act>({ op: "open", head: currentHead }, 3));

      return out;
    }

    if (snap.pendingFetch) {
      out.push(choice<Act>({ op: "resolveFetch", head: currentHead }, 2));
      out.push(choice<Act>({ op: "failFetchBlocked" }, 2));
      out.push(choice<Act>({ op: "failFetchService" }, 2));
    }

    if (snap.worktree && !snap.dirty) {
      out.push(choice<Act>({ op: "editDirty" }));
    }

    if (!snap.pendingReviewed) {
      out.push(choice<Act>({ op: "startReviewed", head: snap.head ?? currentHead }));
    }

    out.push(choice<Act>({ op: "remove" }, 2));

    if (w.state.hostHead < 3) {
      out.push(choice<Act>({ op: "reportHead", head: `h${w.state.hostHead + 1}` }));
    }

    if (snap.state === "stale" || snap.state === "blocked") {
      out.push(choice<Act>({ op: "update", discardChanges: false }, 2));
      out.push(choice<Act>({ op: "update", discardChanges: true }));
    }

    return out;
  },
  act(w, action) {
    w.hosts.daemon.send(action);
  },
  reply(w, sent, rawReply) {
    const reply = decodeReply(rawReply);

    if (sent.action.op === "reportHead" && reply.accepted) {
      w.state.hostHead = Math.max(w.state.hostHead, Number(sent.action.head.slice(1)));
    }

    if (!reply.accepted || reply.sequence === null || reply.sequence <= w.state.lastOpSeq) return;

    if (sent.action.op === "open") {
      w.state.removeRequested = false;
      w.state.lastOp = "fetch";
      w.state.lastOpSeq = reply.sequence;
    } else if (sent.action.op === "update") {
      w.state.removeRequested = false;
      w.state.lastOp = "update";
      w.state.lastOpSeq = reply.sequence;
    } else if (sent.action.op === "remove") {
      w.state.removeRequested = true;
      w.state.lastOp = "remove";
      w.state.lastOpSeq = reply.sequence;
    }
  },
  check(w) {
    const snap = w.snapshots.daemon;

    // Git work in flight holds the checkout's lock, so a Remove waits for it.
    if (w.state.removeRequested && !snap.pendingFetch && !snap.pendingReviewed) {
      checkRemoveOutcome(snap);
    }

    if (snap.state === "blocked") {
      checkBlockedDuring(snap, w.state.lastOp);
    }

    if (snap.worktree && !snap.pendingFetch && snap.state !== "fetching") {
      expect(snap.head, "recorded-head-is-git-head").toEqual(snap.gitHead);
    }

    if (snap.state === "absent" && !snap.pendingReviewed) {
      expect(snap.worktree, "worktree-cleaned-on-absent").toEqual(false);
      expect(snap.reviewedRef, "no-leaked-reviewed-ref").toEqual(null);
    }
  },
});

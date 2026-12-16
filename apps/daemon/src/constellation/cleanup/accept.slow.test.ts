import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentSession,
  Attempt,
  AttemptId,
  CommandId,
  ConstellationSettings,
  ConstellationTransferError,
  DomainEvent,
  PlanOperation,
  type PreparedWorktree,
  ReviewAction,
  SessionId,
  TaskDefinition,
  TaskId,
  Workspace,
  Worktree,
  WorktreeRequest,
} from "@polaris/protocol";
import { Effect, Layer, Schema, Struct } from "effect";
import { AT, C, CID, draft, HOST, LEAD, report, WS } from "../../engine/constellation.testing.ts";
import { worktreeIdFor } from "../../engine/decider.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import {
  ConstellationOwner,
  ConstellationRuntime,
  type ConstellationRuntimeService,
} from "../runtime.ts";
import { Constellations } from "../service.ts";
import { leadCheckout } from "../leadCheckout.ts";
import { withWorktreePreparation } from "../transfers/preparation.ts";
import { TransferStorage } from "../transfers/storage.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { CleanupReports } from "./reports.ts";
import { branchExists, git, initRepo } from "./repo.testing.ts";
import { McpBinding } from "../../mcp/binding.ts";
import { constellationTools } from "../../mcp/tools/index.ts";
import { leadDismissedLog } from "../../vulnerabilities/leadDismissed.testing.ts";

const A = TaskId.make("A");

const G = TaskId.make("G");

const WORKER = SessionId.make("w-A");

const user = { kind: "user" as const };

let dir = "";

let lead = "";

let tree = "";

/** What the stubbed session allocation (the L layer) places for the next dispatch. */
let next: ReadonlyArray<Attempt> = [];

beforeEach(() => {
  dir = newTempDir("cleanup-accept-");
  ({ lead } = initRepo(dir));
  next = [];
});

afterEach(() => {
  if (tree !== "" && existsSync(join(tree, "cache"))) chmodSync(join(tree, "cache"), 0o755);
  removeTempDir(dir);
  removeTempDir(`${lead}.worktrees`);
});

const allocation: ConstellationRuntimeService = {
  prepare: () =>
    Effect.sync(() => ({
      attempts: next,
      newLeadSessionId: null,
      claimProbe: null,
      recordedChecks: [],
    })),
  afterCommit: () => Effect.void,
  resumeWorking: () => Effect.void,
};

const layer = () => {
  const base = Layer.mergeAll(ConstellationWorktrees.layer, CleanupReports.layer).pipe(
    Layer.provideMerge(TransferStorage.layer(join(dir, "transfers.sqlite"))),
    Layer.provideMerge(EventStore.layerSqlite(join(dir, "state.sqlite"))),
    Layer.provideMerge(Layer.succeed(ConstellationOwner)(HOST))
  );

  return Constellations.layer.pipe(
    Layer.provideMerge(Layer.effect(ConstellationRuntime, withWorktreePreparation(allocation))),
    Layer.provideMerge(base)
  );
};

const run = <T, E>(
  effect: Effect.Effect<
    T,
    E,
    Constellations | ConstellationWorktrees | EventStore | TransferStorage
  >
) => Effect.runPromise(effect.pipe(Effect.provide(layer())));

const session = (id: SessionId, cwd: string) =>
  new AgentSession({
    id,
    workspaceId: WS,
    harness: "codex",
    title: id,
    cwd,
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
    createdAt: AT,
    updatedAt: AT,
  });

/** Seeds the Workspace and sessions, starts the graph with `tasks`, and places A's worktree. */
const start = (tasks: ReadonlyArray<TaskDefinition>) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    yield* store.commit({
      commandId: CommandId.make("seed"),
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: WS,
              path: lead,
              name: "test",
              isGitRepo: true,
              worktreeRoot: `${lead}.worktrees`,
              hidden: false,
              registeredAt: AT,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({ session: session(LEAD, lead) }),
          DomainEvent.cases.SessionCreated.make({ session: session(WORKER, lead) }),
        ]),
    });
    const graphs = yield* Constellations;
    yield* graphs.command(
      user,
      CommandId.make("plan"),
      C.Plan.make({
        constellationId: CID,
        start: {
          name: "Build",
          workspaceId: WS,
          leadSessionId: LEAD,
          settings: new ConstellationSettings({}),
        },
        operations: tasks.map((t) => PlanOperation.cases.Add.make({ task: t })),
      })
    );

    const placed = yield* (yield* ConstellationWorktrees).prepare(
      WorktreeRequest.make({
        key: "dispatch:A",
        constellationId: CID,
        task: tasks[0]!,
        repoPath: lead,
        leadPath: lead,
        branchPrefix: "polaris",
        base: null,
        worktree: null,
        branch: null,
      })
    );

    tree = placed.worktree;

    return { graphs, placed };
  });

/** Dispatches one Task whose Attempt works in `worktree` on `branch`, and claims it at `head`. */
const claim = (
  graphs: Constellations["Service"],
  taskId: TaskId,
  attempt: { id: string; session: SessionId; worktree: string; branch: string; base: string },
  head: string
) =>
  Effect.gen(function* () {
    next = [
      Attempt.make(
        Struct.assign(draft(taskId, attempt.id, attempt.session), {
          worktree: attempt.worktree,
          branch: attempt.branch,
          base: attempt.base,
        })
      ),
    ];
    yield* graphs.command(
      user,
      CommandId.make(`dispatch-${taskId}`),
      C.Dispatch.make({ constellationId: CID })
    );
    next = [];
    const id = AttemptId.make(attempt.id);

    const claimed = yield* graphs.command(
      { kind: "session", sessionId: attempt.session },
      CommandId.make(`claim-${taskId}`),
      C.WorkerClaim.make({
        constellationId: CID,
        attemptId: id,
        claim: report(attempt.branch, head),
      })
    );

    return { id, claimed };
  });

/** Dispatches, claims and accepts one Task whose Attempt works in `worktree` on `branch`. */
const settle = (
  graphs: Constellations["Service"],
  taskId: TaskId,
  attempt: { id: string; session: SessionId; worktree: string; branch: string; base: string },
  head: string
) =>
  Effect.gen(function* () {
    const { id, claimed } = yield* claim(graphs, taskId, attempt, head);

    return yield* graphs.command(
      user,
      CommandId.make(`accept-${taskId}`),
      C.Review.make({
        constellationId: CID,
        attemptId: id,
        revision: claimed.constellation!.attempts.find((a) => a.id === id)!.revision,
        action: ReviewAction.cases.Accept.make({ mergedHead: head, receipts: [] }),
      })
    );
  });

/** A's worker commits its work in the placed worktree. */
const work = (placed: PreparedWorktree) => {
  writeFileSync(join(placed.worktree, "a.txt"), "work");
  git(placed.worktree, "add", ".");
  git(placed.worktree, "commit", "-q", "-m", "A");

  return git(placed.worktree, "rev-parse", "HEAD");
};

const workerA = (placed: PreparedWorktree) => ({
  id: "a1",
  session: WORKER,
  worktree: placed.worktree,
  branch: placed.branch,
  base: placed.base,
});

/** The review tool's arguments as they cross the transport. */
const asJson = (input: { task: TaskId; revision: number; action: ReviewAction }) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(input));

const finalA = new TaskDefinition({ id: A, title: "A", brief: "Do A", kind: "task", final: true });

test("accepting the final Task merges, completes, and removes its worktree; the result and status say so", async () => {
  await run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const store = yield* EventStore;
      const worktreeId = worktreeIdFor(placed.worktree);
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.WorktreeDetected.make({
              worktree: new Worktree({
                id: worktreeId,
                workspaceId: WS,
                path: placed.worktree,
                branch: placed.branch,
                head: placed.base,
                createdBySessionId: WORKER,
                isMain: false,
              }),
            }),
          ]),
      });
      const result = yield* settle(graphs, A, workerA(placed), work(placed));
      expect((yield* store.model).worktrees.has(worktreeId)).toBe(false);

      expect(result.constellation?.state).toBe("completed");
      expect(result.summary).toContain(
        `Worktree cleanup: removed 1, kept 0 (branches kept).\n- removed A ${JSON.stringify(tree)}`
      );
      expect(existsSync(tree)).toBe(false);
      expect(branchExists(lead, placed.branch)).toBe(true);
      expect((yield* graphs.status(user, CID, false)).summary).toContain(
        `- removed A ${JSON.stringify(tree)}`
      );
    })
  );
});

test("accepting the Gate removes the worktree of the Task it merges, not before", async () => {
  await run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([
        new TaskDefinition({ id: A, title: "A", brief: "Do A", kind: "task" }),
        new TaskDefinition({ id: G, title: "G", brief: "Check", kind: "gate", deps: [A] }),
      ]);

      const acceptedA = yield* settle(graphs, A, workerA(placed), work(placed));

      expect(acceptedA.summary).not.toContain("Worktree cleanup");
      expect(existsSync(tree)).toBe(true);

      const worktree = yield* Effect.promise(() => leadCheckout(acceptedA.constellation!, lead));

      if (worktree instanceof ConstellationTransferError) throw worktree;

      const head = git(worktree, "rev-parse", "HEAD");
      const branch = git(worktree, "branch", "--show-current");
      const gate = { id: "g1", session: LEAD, worktree, branch, base: head };
      const acceptedG = yield* settle(graphs, G, gate, head);

      expect(acceptedG.summary).toContain(`- removed A ${JSON.stringify(tree)}`);
      expect(existsSync(tree)).toBe(false);
      expect(existsSync(join(worktree, "a.txt"))).toBe(true);
    })
  );
});

test("a removal that fails leaves the completion committed and lists the worktree as kept", async () => {
  await run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const head = work(placed);
      // An ignored, read-only directory: the worktree is clean, but git can't delete it.
      mkdirSync(join(tree, "cache"));
      writeFileSync(join(tree, "cache", "blob"), "x");
      chmodSync(join(tree, "cache"), 0o555);

      const result = yield* settle(graphs, A, workerA(placed), head);

      expect(result.constellation?.state).toBe("completed");
      expect(result.summary).toContain(`- kept A ${JSON.stringify(tree)}: "The removal failed:`);
      expect((yield* graphs.status(user, CID, true)).constellation?.state).toBe("completed");
      // git deletes what it can first; on Windows the read-only attribute blocks only the rmdir.
      expect(existsSync(join(tree, "cache"))).toBe(true);
    })
  );
});

test("the Lead's review that accepts the final Task lists the Lead's dismissals with the completion", async () => {
  await run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const store = yield* EventStore;
      const head = work(placed);
      const { claimed } = yield* claim(graphs, A, workerA(placed), head);

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed(leadDismissedLog(WS, CID, LEAD, ["The driver binds the term."])),
      });

      const review = constellationTools(
        McpBinding.cases.Lead.make({ constellationId: CID, sessionId: LEAD }),
        graphs
      ).find((tool) => tool.name === "review")!;

      const result = yield* Effect.promise(() =>
        review.call(
          asJson({
            task: A,
            revision: claimed.revision,
            action: ReviewAction.cases.Accept.make({ mergedHead: head, receipts: [] }),
          })
        )
      );

      const said = result.content.map((part) => part.text).join("\n");

      expect(result.isError).not.toBe(true);
      expect((yield* graphs.status(user, CID, true)).constellation?.state).toBe("completed");
      expect(said).toContain(
        'Dismissed by the lead, not the user (1):\n  V-1 (High, False positive): "The driver binds the term."'
      );
    })
  );
});

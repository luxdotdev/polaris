/** Receipts through the real recorder, git, Claim and Accept: which code a check ran on (ADR 0011). */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentSession,
  Attempt,
  AttemptId,
  CheckReceipt,
  CommandId,
  ConstellationSettings,
  DomainEvent,
  PlanOperation,
  ReviewAction,
  SessionId,
  TaskDefinition,
  TaskId,
  ToolCallReference,
  Turn,
  TurnId,
  TurnItem,
  Workspace,
  WorktreeRequest,
} from "@polaris/protocol";
import { Effect, identity, Layer, Struct } from "effect";
import { CommandCodes } from "../../engine/commandCode.ts";
import { AT, C, CID, draft, HOST, LEAD, report, WS } from "../../engine/constellation.testing.ts";
import { CommandSnapshots } from "../../git/commandSnapshots.ts";
import { resetSnapshotCaches, snapshotTree } from "../../git/snapshot.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { git, initRepo } from "../cleanup/repo.testing.ts";
import { receiptLine } from "../claimDraft.ts";
import { integrationWorktreePath } from "../leadCheckout.ts";
import { ConstellationOwner, ConstellationRuntime } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { statusOutline } from "../status.ts";
import { withWorktreePreparation } from "../transfers/preparation.ts";
import { TransferStorage } from "../transfers/storage.ts";
import { ConstellationWorktrees } from "../worktrees.ts";

const A = TaskId.make("A");

const WORKER = SessionId.make("w-A");

const ATTEMPT = AttemptId.make("a1");

const user = { kind: "user" as const };

let dir = "";

let lead = "";

let repo = "";

let next: ReadonlyArray<Attempt> = [];

beforeEach(() => {
  dir = realpathSync.native(newTempDir("receipt-code-"));
  ({ lead, repo } = initRepo(dir));
  next = [];
});

afterEach(() => {
  resetSnapshotCaches();
  removeTempDir(dir);
});

const layer = () =>
  Constellations.layer.pipe(
    Layer.provideMerge(
      Layer.effect(
        ConstellationRuntime,
        withWorktreePreparation({
          prepare: () =>
            Effect.sync(() => ({
              attempts: next,
              newLeadSessionId: null,
              claimProbe: null,
              recordedChecks: [],
            })),
          afterCommit: () => Effect.void,
          resumeWorking: () => Effect.void,
        })
      )
    ),
    Layer.provideMerge(
      ConstellationWorktrees.layer.pipe(
        Layer.provideMerge(TransferStorage.layer(join(dir, "transfers.sqlite"))),
        Layer.provideMerge(EventStore.layerSqlite(join(dir, "state.sqlite"))),
        Layer.provideMerge(Layer.succeed(ConstellationOwner)(HOST))
      )
    )
  );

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

const commit = Effect.fnUntraced(function* (...events: ReadonlyArray<DomainEvent>) {
  yield* (yield* EventStore).commit({ commandId: null, decide: () => Effect.succeed(events) });
});

const startTurn = (sessionId: SessionId, id: string) =>
  commit(
    DomainEvent.cases.TurnStarted.make({
      turn: new Turn({
        id: TurnId.make(id),
        sessionId,
        index: 0,
        prompt: id,
        attachments: [],
        model: null,
        effort: null,
        status: "working",
        checkpointBefore: null,
        checkpointAfter: null,
        startedAt: AT,
        endedAt: null,
      }),
    })
  );

/** Slow enough for any runner, as nothing here is about the snapshots' limits; `last` waits for the latest. */
const patient = () => {
  let last: Promise<unknown> = Promise.resolve();

  const snapshots = new CommandSnapshots({
    budgetMs: 60_000,
    offMs: 60_000,
    hardMs: 60_000,
    snapshot: (cwd, signal) => {
      const taking = snapshotTree(cwd, signal);
      last = taking;

      return taking;
    },
  });

  return { snapshots, last: () => last.then(() => Bun.sleep(0)) };
};

interface Run {
  readonly sessionId?: SessionId;
  readonly cwd: string;
  readonly id: string;
  readonly command?: string;
  /** What happens in the checkout while the command runs. */
  readonly during?: () => void;
}

/** One passing command, seen as it starts and as it ends, as the Supervisor records it. */
const ran = Effect.fnUntraced(function* ({
  sessionId = WORKER,
  cwd,
  id,
  command = "bun test",
  during,
}: Run) {
  const store = yield* EventStore;
  const { snapshots, last } = patient();
  const codes = new CommandCodes(snapshots, 60_000);
  const turnId = TurnId.make(`turn-${sessionId}`);

  const item = (status: "running" | "completed") =>
    TurnItem.cases.CommandExecution.make({
      id,
      command,
      cwd,
      realCwd: realpathSync.native(cwd),
      output: "",
      exitCode: status === "running" ? null : 0,
      status,
    });

  yield* codes.seen(yield* store.model, { sessionId, turnId, item: item("running") });
  yield* Effect.promise(last);
  during?.();

  const passed = item("completed");
  const of = { sessionId, turnId, item: passed };

  const { item: done } = yield* codes.completed(yield* store.model, of, {
    item: passed,
    redactText: identity,
  });

  yield* commit(
    DomainEvent.cases.TurnItemCompleted.make({ sessionId, turnId, subagentId: null, item: done })
  );
});

/** A graph whose worker has Task A in a worktree of its own. */
const dispatched = Effect.gen(function* () {
  const graphs = yield* Constellations;
  const task = new TaskDefinition({ id: A, title: "A", brief: "Do A", kind: "task" });

  yield* commit(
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
    DomainEvent.cases.SessionCreated.make({ session: session(LEAD, lead) })
  );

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
      operations: [PlanOperation.cases.Add.make({ task })],
    })
  );

  const placed = yield* (yield* ConstellationWorktrees).prepare(
    WorktreeRequest.make({
      key: "dispatch:A",
      constellationId: CID,
      task,
      repoPath: lead,
      leadPath: lead,
      branchPrefix: "polaris",
      base: null,
      worktree: null,
      branch: null,
    })
  );

  const { worktree, branch, base } = placed;
  yield* commit(DomainEvent.cases.SessionCreated.make({ session: session(WORKER, worktree) }));
  next = [Attempt.make(Struct.assign(draft(A, ATTEMPT, WORKER), { worktree, branch, base }))];
  yield* graphs.command(
    user,
    CommandId.make("dispatch"),
    C.Dispatch.make({ constellationId: CID })
  );
  next = [];
  yield* startTurn(WORKER, `turn-${WORKER}`);
  yield* startTurn(LEAD, `turn-${LEAD}`);

  const attempt = (yield* (yield* EventStore).model).constellations.get(CID)!.graph.attempts[0]!;

  return { graphs, attempt, worktree, branch };
});

const verified = (sessionId: SessionId, itemId: string, label = "tests") =>
  CheckReceipt.cases.Verified.make({
    label,
    item: new ToolCallReference({
      hostId: HOST,
      sessionId,
      turnId: TurnId.make(`turn-${sessionId}`),
      itemId,
    }),
  });

type Placed = Effect.Success<typeof dispatched>;

/** Claims the worktree's head with `command` as the worker names it, through the claim tool's path. */
const claimed = Effect.fnUntraced(function* (at: Placed, command: string) {
  const worker = { kind: "session", sessionId: WORKER } as const;
  const item = yield* at.graphs.claimDraft.receipt(worker, { command }, at.attempt);
  const head = git(at.worktree, "rev-parse", "HEAD");

  const result = yield* at.graphs.command(
    worker,
    CommandId.make("claim"),
    C.WorkerClaim.make({
      constellationId: CID,
      attemptId: ATTEMPT,
      claim: Struct.assign(report(at.branch, head), {
        receipts: [CheckReceipt.cases.Verified.make({ label: "tests", item })],
      }),
    })
  );

  return { head, attempt: result.constellation!.attempts[0]! };
});

const write = (root: string, text: string, file = "a.txt") => writeFileSync(join(root, file), text);

const save = (root: string, message = "A") => {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
};

const run = <T, E>(
  effect: Effect.Effect<
    T,
    E,
    Constellations | ConstellationWorktrees | EventStore | TransferStorage
  >
) => Effect.runPromise(effect.pipe(Effect.provide(layer())));

type Steps = (at: Placed) => Effect.Effect<void, unknown, EventStore>;

const test1 = (cwd: string, during?: () => void) =>
  ran({ cwd, id: "test", ...(during !== undefined && { during }) });

const onClaimedCode: ReadonlyArray<readonly [string, Steps]> = [
  [
    "was tested, then committed",
    ({ worktree }) =>
      Effect.sync(() => write(worktree, "work")).pipe(
        Effect.andThen(test1(worktree)),
        Effect.andThen(Effect.sync(() => save(worktree)))
      ),
  ],
  [
    "was committed, then tested",
    ({ worktree }) =>
      Effect.sync(() => {
        write(worktree, "work");
        save(worktree);
      }).pipe(Effect.andThen(test1(worktree))),
  ],
  [
    "was committed by the command that tested it",
    ({ worktree }) =>
      Effect.sync(() => write(worktree, "work")).pipe(
        Effect.andThen(test1(worktree, () => save(worktree)))
      ),
  ],
  [
    "had its commit message amended",
    ({ worktree }) =>
      Effect.sync(() => {
        write(worktree, "work");
        save(worktree);
      }).pipe(
        Effect.andThen(test1(worktree)),
        Effect.andThen(
          Effect.sync(() => git(worktree, "commit", "-q", "--amend", "-m", "Better words"))
        )
      ),
  ],
  [
    "was tested on a detached HEAD",
    ({ worktree, branch }) =>
      Effect.sync(() => {
        write(worktree, "work");
        save(worktree);
        git(worktree, "checkout", "-q", "--detach");
      }).pipe(
        Effect.andThen(test1(worktree)),
        Effect.andThen(Effect.sync(() => git(worktree, "checkout", "-q", branch)))
      ),
  ],
];

const onOtherCode: ReadonlyArray<readonly [string, "other" | "changed" | "unknown", Steps]> = [
  [
    "was edited after the test",
    "other",
    ({ worktree }) =>
      Effect.sync(() => write(worktree, "work")).pipe(
        Effect.andThen(test1(worktree)),
        Effect.andThen(
          Effect.sync(() => {
            write(worktree, "more");
            save(worktree);
          })
        )
      ),
  ],
  [
    "was amended with an edit",
    "other",
    ({ worktree }) =>
      Effect.sync(() => {
        write(worktree, "work");
        save(worktree);
      }).pipe(
        Effect.andThen(test1(worktree)),
        Effect.andThen(
          Effect.sync(() => {
            write(worktree, "more");
            git(worktree, "commit", "-q", "-a", "--amend", "--no-edit");
          })
        )
      ),
  ],
  [
    "was rebased onto newer work",
    "other",
    ({ worktree }) =>
      Effect.sync(() => {
        write(worktree, "work");
        save(worktree);
      }).pipe(
        Effect.andThen(test1(worktree)),
        Effect.andThen(
          Effect.sync(() => {
            write(repo, "upstream", "b.txt");
            save(repo, "upstream");
            git(worktree, "rebase", "-q", "trunk");
          })
        )
      ),
  ],
  [
    "changed while the test ran",
    "changed",
    ({ worktree }) =>
      Effect.sync(() => write(worktree, "work")).pipe(
        Effect.andThen(test1(worktree, () => write(worktree, "more"))),
        Effect.andThen(Effect.sync(() => save(worktree)))
      ),
  ],
  [
    "was tested where the command's text doesn't say",
    "unknown",
    ({ worktree }) =>
      Effect.sync(() => {
        write(worktree, "work");
        save(worktree);
      }).pipe(Effect.andThen(ran({ cwd: worktree, id: "test", command: 'cd "$DIR" && bun test' }))),
  ],
];

describe("a worker's pass", () => {
  test.each(onClaimedCode)("stays Verified when the code %s (V-93)", async (_, steps) => {
    const receipt = await run(
      Effect.gen(function* () {
        const at = yield* dispatched;
        yield* steps(at);

        return (yield* claimed(at, "bun test")).attempt.claim!.receipts[0]!;
      })
    );

    expect(receipt).toMatchObject({ ranBy: "worker", code: "claimed" });
    expect(receiptLine(receipt)).toContain("on the claimed code");
  });

  test.each(onOtherCode)(
    "is kept but verifies nothing when the code %s (V-93)",
    async (_, code, steps) => {
      const { claim, accepted, outline } = await run(
        Effect.gen(function* () {
          const at = yield* dispatched;
          yield* steps(at);
          const command = code === "unknown" ? 'cd "$DIR" && bun test' : "bun test";
          const { head, attempt } = yield* claimed(at, command);

          const outline = statusOutline(
            (yield* (yield* EventStore).model).constellations.get(CID)!
          );

          const result = yield* at.graphs.command(
            user,
            CommandId.make("accept"),
            C.Review.make({
              constellationId: CID,
              attemptId: ATTEMPT,
              revision: attempt.revision,
              // The Desktop App sends the Claim's receipts back with the Accept.
              action: ReviewAction.cases.Accept.make({
                mergedHead: head,
                receipts: attempt.claim!.receipts,
              }),
            })
          );

          return {
            claim: attempt.claim!,
            accepted: result.constellation!.attempts[0]!,
            outline,
          };
        })
      );

      expect(claim.receipts[0]).toMatchObject({
        exitCode: 0,
        ran: { by: "worker", code, item: { itemId: "test" } },
      });
      expect(accepted).toMatchObject({ state: "accepted", evidence: "reported" });
      expect(accepted.receipts).toEqual([claim.receipts[0]!, claim.receipts[0]!]);
      expect(outline).toContain("not verified: the worker ran");
    }
  );
});

/** A Lead's Accept that adds its own command, run where and when `check` says. */
const leadAccept = (
  check: (at: Placed, integration: string) => Effect.Effect<void, unknown, EventStore>
) =>
  run(
    Effect.gen(function* () {
      const at = yield* dispatched;
      write(at.worktree, "work");
      save(at.worktree);
      yield* test1(at.worktree);
      const { head, attempt } = yield* claimed(at, "bun test");
      const integration = integrationWorktreePath(repo, CID);
      yield* check(at, integration);

      const result = yield* at.graphs.command(
        { kind: "session", sessionId: LEAD },
        CommandId.make("accept"),
        C.Review.make({
          constellationId: CID,
          attemptId: ATTEMPT,
          revision: attempt.revision,
          action: ReviewAction.cases.Accept.make({
            mergedHead: head,
            receipts: [verified(LEAD, "mine", "full suite")],
          }),
        })
      );

      return { receipt: result.constellation!.attempts[0]!.receipts[1]!, integration };
    })
  );

const mine = (cwd: string, command?: string) =>
  ran({ sessionId: LEAD, id: "mine", cwd, ...(command !== undefined && { command }) });

describe("a Lead's own check on its Accept (V-103)", () => {
  test("is Verified in the Attempt's worktree at the claimed head, by cd from its own checkout", async () => {
    const { receipt } = await leadAccept(({ worktree }) =>
      mine(lead, `cd "${worktree}" && bun test`)
    );

    expect(receipt).toMatchObject({ ranBy: "lead", code: "claimed" });
  });

  test("stays Verified when the Attempt's worktree is removed before the Accept", async () => {
    const { receipt } = await leadAccept(({ worktree }) =>
      mine(worktree).pipe(
        Effect.andThen(Effect.sync(() => git(repo, "worktree", "remove", worktree)))
      )
    );

    expect(receipt).toMatchObject({ ranBy: "lead", code: "claimed" });
  });

  test("is Verified in the integration worktree on the merged code", async () => {
    const { receipt } = await leadAccept((at, integration) =>
      Effect.sync(() => {
        write(integration, "sibling", "b.txt");
        save(integration, "sibling");
        git(integration, "merge", "-q", "--no-edit", at.branch);
      }).pipe(Effect.andThen(mine(integration)))
    );

    expect(receipt).toMatchObject({ ranBy: "lead", code: "merged" });
  });

  test("is reported when it ran in the integration worktree before the merge", async () => {
    const { receipt } = await leadAccept((_, integration) => mine(integration));

    expect(receipt).toMatchObject({ ran: { by: "lead", code: "other" } });
    expect(receiptLine(receipt)).toContain("on different code");
  });

  test("is reported with its directory when that is none of the Constellation's", async () => {
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(elsewhere);
    const { receipt } = await leadAccept(() => mine(elsewhere));

    expect(receipt).toMatchObject({
      ran: { by: "lead", code: "elsewhere", directory: elsewhere },
    });
    // The line quotes it, which doubles a Windows path's backslashes.
    expect(receiptLine(receipt)).toContain(JSON.stringify(elsewhere).slice(1, -1));
  });

  test("is reported when another repository holds the same files", async () => {
    const { receipt } = await leadAccept((at) => {
      const clone = join(dir, "clone");
      git(dir, "clone", "-q", at.worktree, clone);

      return mine(clone);
    });

    expect(receipt).toMatchObject({ ran: { code: "elsewhere" } });
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import {
  AgentSession,
  Attempt,
  AttemptCause,
  Claim,
  CommandId,
  ConstellationEvent,
  ConstellationSettings,
  DomainEvent,
  ExitCondition,
  PlanOperation,
  ReviewAction,
  SessionId,
  TaskDefinition,
  WorkerPlacement,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer, Stream, Struct } from "effect";
import { AT, C, CID, HOST, LEAD, WS, draft } from "../engine/constellation.testing.ts";
import { commitAll, makeRepo, removeTempDir, write } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { dispatchCommandId } from "./dispatchIdentity.ts";
import { windowCommandId } from "./windowId.ts";
import { C1, L } from "./loop/loop.testing.ts";
import { ConstellationOwner, ConstellationRuntime } from "./runtime.ts";
import { Constellations } from "./service.ts";
import { loopedReview } from "./sweeps/loop.testing.ts";
import { SR } from "./sweeps/testing.ts";
import { prepareWorkerAttempts } from "./transfers/index.ts";
import { RemotePlacements } from "./transfers/placements.ts";
import { TransferStorage } from "./transfers/storage.ts";
import { ConstellationWorktrees } from "./worktrees.ts";

const user = { kind: "user" as const };

const WORKERS = [1, 2, 3].map((n) => SessionId.make(`worker-${n}`));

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

/** How many worker Sessions were placed: each is a new worker. */
let placed = 0;

/** The real worker preparation and worktree cache; only the Session is faked, as composition makes it. */
const layer = Constellations.layer.pipe(
  Layer.provideMerge(EventStore.layerSqlite(":memory:")),
  Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
  Layer.provide(
    Layer.effect(ConstellationRuntime)(
      Effect.gen(function* () {
        const context = yield* Effect.context<ConstellationWorktrees | RemotePlacements>();

        return {
          prepare: (_binding, input, model, commandId) =>
            prepareWorkerAttempts(input, model, commandId, {
              defaultWorker: (graph) => WorkerPlacement.cases.New.make({ hostId: graph.hostId }),
              prepareSession: (prep) =>
                Effect.sync(() =>
                  Attempt.make(
                    Struct.assign(draft(prep.task.id, `${prep.key}:attempt`), {
                      sessionId: WORKERS[placed++]!,
                      worktree: prep.worktree.worktree,
                      branch: prep.worktree.branch,
                      base: prep.worktree.base,
                      cause:
                        prep.previous === null
                          ? AttemptCause.cases.Initial.make({})
                          : AttemptCause.cases.Followup.make({ ref: prep.previous.id }),
                    })
                  )
                ),
            }).pipe(
              Effect.provide(context),
              Effect.map((attempts) => {
                const latest = [...model.constellations.values()][0]?.graph.attempts.at(-1);

                return {
                  attempts,
                  newLeadSessionId: null,
                  claimProbe:
                    latest === undefined
                      ? null
                      : { dirtyPaths: [], branch: latest.branch, head: "head" },
                  recordedChecks: [],
                };
              })
            ),
          afterCommit: () => Effect.void,
          resumeWorking: () => Effect.void,
        };
      })
    )
  ),
  Layer.provide(ConstellationWorktrees.layer),
  Layer.provide(TransferStorage.layer(":memory:")),
  Layer.provide(
    Layer.succeed(RemotePlacements)({
      request: () => Effect.die("no remote Host in this test"),
      resolve: () => Effect.void,
      watch: Stream.die("no remote Host in this test"),
    })
  )
);

const seed = (root: string) =>
  Effect.gen(function* () {
    yield* (yield* EventStore).commit({
      commandId: CommandId.make("seed"),
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: WS,
              path: root,
              name: "test",
              isGitRepo: true,
              worktreeRoot: `${root}.worktrees`,
              hidden: false,
              registeredAt: AT,
            }),
          }),
          ...[LEAD, ...WORKERS].map((id) =>
            DomainEvent.cases.SessionCreated.make({ session: session(id, root) })
          ),
        ]),
    });
    yield* (yield* Constellations).command(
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
        operations: [
          new TaskDefinition({
            id: L,
            title: "Loop",
            brief: "",
            kind: "task",
            loop: { until: ExitCondition.cases.Command.make({ command: "true" }), cap: 3 },
          }),
          new TaskDefinition({ id: C1, title: "C1", brief: "Run", kind: "task", parent: L }),
        ].map((task) => PlanOperation.cases.Add.make({ task })),
      })
    );
  });

/** `dispatch { taskId: C1, worker: { host } }` committed under `id`. */
const dispatch = (id: CommandId) =>
  Effect.gen(function* () {
    const result = yield* (yield* Constellations).command(
      user,
      id,
      C.Dispatch.make({
        constellationId: CID,
        tasks: [{ taskId: C1, worker: WorkerPlacement.cases.New.make({ hostId: HOST }) }],
      })
    );

    /** Each Attempt as `round:worker session`. */
    return (result.constellation?.attempts ?? []).map((a) => `${a.round}:${a.sessionId}`);
  });

/** Round 1's worker claims, the Lead accepts and merges, and the Loop starts Round 2. */
const nextRound = (root: string) =>
  Effect.gen(function* () {
    const graphs = yield* Constellations;
    const store = yield* EventStore;
    const first = (yield* store.model).constellations.get(CID)!.graph.attempts[0]!;

    const claimed = yield* graphs.command(
      { kind: "session", sessionId: first.sessionId },
      CommandId.make("claim"),
      C.WorkerClaim.make({
        constellationId: CID,
        attemptId: first.id,
        claim: new Claim({
          branch: first.branch,
          head: "head",
          commits: ["head"],
          receipts: [],
          notDone: [],
          followups: [],
          questions: [],
          outsideArea: [],
          decisions: [],
          summary: "Done.",
        }),
      })
    );

    const accepted = yield* graphs.command(
      user,
      CommandId.make("accept"),
      C.Review.make({
        constellationId: CID,
        attemptId: first.id,
        revision: claimed.constellation!.attempts[0]!.revision,
        action: ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] }),
      })
    );

    write(root, "round-1.txt", "merged\n");
    yield* Effect.promise(() => commitAll(root, "Round 1"));
    yield* store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          ConstellationEvent.cases.LoopRoundStarted.make({
            constellationId: CID,
            revision: accepted.revision + 1,
            taskId: L,
            round: 2,
            at: AT,
          }),
        ]),
    });
  });

let root = "";

const inRepo = async <A, E>(effect: Effect.Effect<A, E, EventStore | Constellations>) => {
  placed = 0;
  root = await makeRepo();

  return Effect.runPromise(effect.pipe(Effect.provide(layer)));
};

afterEach(() => removeTempDir(root));

const ROUND_1 = "1:worker-1";

/** The `mcp:<uuid>:<task>:attempt` shape remote delegation and the Desktop App's id parsing read. */
const CALL_ID = /^mcp:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("a Dispatch's command id (ENG-1224)", () => {
  test("a Loop's Round 2 dispatched with Round 1's call starts a new worker; a retry within a Round doesn't", async () => {
    // An MCP dispatch repeated with identical input inside the retry window: one id throughout.
    const call = windowCommandId(crypto.randomUUID());

    await inRepo(
      Effect.gen(function* () {
        yield* seed(root);
        expect(yield* dispatch(call)).toEqual([ROUND_1]);
        expect(yield* dispatch(call)).toEqual([ROUND_1]);

        yield* nextRound(root);

        const round2 = [ROUND_1, "2:worker-2"];
        expect(yield* dispatch(call)).toEqual(round2);
        expect(yield* dispatch(call)).toEqual(round2);
        expect(placed).toBe(2);

        const attempts = (yield* (yield* EventStore).model).constellations.get(CID)!.graph.attempts;

        for (const a of attempts) expect(a.id.replace(/:C1:attempt$/, "")).toMatch(CALL_ID);
      })
    );
  });

  test("an explicit requestId replayed after its Attempt ended returns its receipt and starts no worker", async () => {
    // An explicit requestId: a digest of the caller, tool, key and input (`mcp/tools/idempotency.ts`).
    const requested = CommandId.make(`mcp:${"e5".repeat(32)}`);

    await inRepo(
      Effect.gen(function* () {
        yield* seed(root);
        expect(yield* dispatch(requested)).toEqual([ROUND_1]);

        yield* nextRound(root);

        expect(yield* dispatch(requested)).toEqual([ROUND_1]);
        expect(placed).toBe(1);
      })
    );
  });

  test("a paired review Task's next Round counts its pairs' ended Attempts", () => {
    const { record } = loopedReview();
    const call = windowCommandId(crypto.randomUUID());

    const id = dispatchCommandId(
      record.graph,
      call,
      C.Dispatch.make({
        constellationId: CID,
        tasks: [{ taskId: SR, worker: WorkerPlacement.cases.New.make({ hostId: HOST }) }],
      })
    );

    expect(record.graph.attempts.some((a) => a.taskId === SR)).toBe(false);
    expect(id).not.toBe(call);
    expect(id).toMatch(CALL_ID);
  });
});

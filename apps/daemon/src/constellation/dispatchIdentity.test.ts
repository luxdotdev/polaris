import { describe, expect, test } from "bun:test";
import {
  AgentSession,
  AttemptCause,
  AttemptId,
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
import { Effect, Layer, Predicate } from "effect";
import { AT, C, CID, HOST, LEAD, WS, draft } from "../engine/constellation.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { C1, L } from "./loop/loop.testing.ts";
import { ConstellationOwner, ConstellationRuntime } from "./runtime.ts";
import { Constellations } from "./service.ts";

const user = { kind: "user" as const };

const session = (id: SessionId) =>
  new AgentSession({
    id,
    workspaceId: WS,
    harness: "codex",
    title: id,
    cwd: "/tmp",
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

/** The ids a Dispatch was prepared under: each one is a placement key's prefix. */
let prepared: Array<CommandId> = [];

/** A new worker's Attempt, following the one before it as `composition/prepare.ts` makes it. */
const attempt = (n: number, worker: SessionId) =>
  draft(
    C1,
    `a${n}`,
    worker,
    n === 1
      ? AttemptCause.cases.Initial.make({})
      : AttemptCause.cases.Followup.make({ ref: AttemptId.make("a1") })
  );

/** Each prepared Dispatch places a new worker, as `{host}` does. */
const layer = Constellations.layer.pipe(
  Layer.provideMerge(EventStore.layerSqlite(":memory:")),
  Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
  Layer.provide(
    Layer.succeed(ConstellationRuntime)({
      prepare: (_binding, input, _model, commandId) =>
        Effect.sync(() => {
          const dispatch = Predicate.isTagged(input, "Dispatch");

          if (dispatch) prepared.push(commandId);
          const worker = SessionId.make(`worker-${prepared.length}`);

          return {
            attempts: dispatch ? [attempt(prepared.length, worker)] : [],
            newLeadSessionId: null,
            claimProbe: { dirtyPaths: [], branch: "polaris/C1", head: "head" },
            recordedChecks: [],
          };
        }),
      afterCommit: () => Effect.void,
      resumeWorking: () => Effect.void,
    })
  )
);

const seed = Effect.gen(function* () {
  yield* (yield* EventStore).commit({
    commandId: CommandId.make("seed"),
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
        ...[LEAD, SessionId.make("worker-1"), SessionId.make("worker-2")].map((id) =>
          DomainEvent.cases.SessionCreated.make({ session: session(id) })
        ),
      ]),
  });
});

const plan = C.Plan.make({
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
});

/** The Lead's dispatch tool call, as an implicit retry window gives it the same id each time. */
const dispatch = Effect.gen(function* () {
  const result = yield* (yield* Constellations).command(
    user,
    CommandId.make("mcp:dispatch-c1"),
    C.Dispatch.make({
      constellationId: CID,
      tasks: [{ taskId: C1, worker: WorkerPlacement.cases.New.make({ hostId: HOST }) }],
    })
  );

  return result.constellation?.attempts ?? [];
});

/** C1's worker claims, the Lead accepts, and the Loop starts Round 2. */
const nextRound = Effect.gen(function* () {
  const graphs = yield* Constellations;
  const worker = { kind: "session" as const, sessionId: SessionId.make("worker-1") };

  const claimed = yield* graphs.command(
    worker,
    CommandId.make("claim"),
    C.WorkerClaim.make({
      constellationId: CID,
      attemptId: draft(C1, "a1").id,
      claim: new Claim({
        branch: "polaris/C1",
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
      attemptId: draft(C1, "a1").id,
      revision: claimed.constellation!.attempts[0]!.revision,
      action: ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] }),
    })
  );

  yield* (yield* EventStore).commit({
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

describe("a Dispatch's command id (ENG-1224)", () => {
  test("a Loop's Round 2 dispatched with Round 1's call starts a new worker; a retry within a Round doesn't", async () => {
    prepared = [];

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* seed;
        yield* (yield* Constellations).command(user, CommandId.make("plan"), plan);

        expect((yield* dispatch).map((a) => a.id)).toEqual([draft(C1, "a1").id]);
        expect((yield* dispatch).map((a) => a.id)).toEqual([draft(C1, "a1").id]);

        yield* nextRound;

        const round2 = yield* dispatch;
        expect(round2.map((a) => [a.id, a.round])).toEqual([
          [draft(C1, "a1").id, 1],
          [draft(C1, "a3").id, 2],
        ]);
        expect(yield* dispatch).toHaveLength(2);
        // Round 2's worker is placed under its own key, never Round 1's.
        expect(new Set(prepared).size).toBe(2);
      }).pipe(Effect.provide(layer))
    );
  });
});

/**
 * V-428 and V-429 (ENG-1416): a session confined by a running paired Sweeps Round leads
 * nothing. Every Lead command, through the real Constellations service, gets one answer.
 */
import { describe, expect, test } from "bun:test";
import {
  AgentSession,
  AnswerAction,
  AttemptId,
  Claim,
  CommandId,
  type ConstellationCommand,
  ConstellationId,
  ConstellationSettings,
  DomainEvent,
  LoopAction,
  MessageTarget,
  PlanOperation,
  ReviewAction,
  SessionId,
  SetConstellationStateAction,
  type TaskId,
  TurnId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect, Layer, Schema } from "effect";
import { decideConstellation } from "../../engine/constellation.ts";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import {
  A,
  AT,
  C,
  CID,
  HOST,
  LEAD,
  WS,
  ctx,
  draft,
  foldDecision,
  task,
} from "../../engine/constellation.testing.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationOwner, ConstellationRuntime } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { NEW, ONE, review, SR, SR1, SR2, TWO } from "./testing.ts";

const SUB = SessionId.make("pair-one-subagent");

const ORPHAN = SessionId.make("orphan-subagent");

const LEAD_SUB = SessionId.make("lead-subagent");

const C2 = ConstellationId.make("c2");

const W1 = AttemptId.make("w1");

const W2 = AttemptId.make("w2");

const session = (id: SessionId, parent?: SessionId) => {
  const plain = new AgentSession({
    id,
    workspaceId: WS,
    harness: "claude",
    title: id,
    cwd: "/code",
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

  return parent === undefined
    ? plain
    : Schema.decodeSync(AgentSession)({
        ...Schema.encodeSync(AgentSession)(plain),
        subagent: {
          parentSessionId: parent,
          parentTurnId: TurnId.make("t"),
          name: id,
          background: false,
        },
      });
};

const must = (decision: ReturnType<typeof decideConstellation>) => {
  if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));

  return decision.events;
};

/** C1: SR's pairs running (TWO has claimed), A beside it, `lead` in the seat; C2 led by ONE. */
const seed = (lead: SessionId): ReadonlyArray<DomainEvent> => {
  const plan = must(
    decideConstellation(
      undefined,
      C.Plan.make({
        constellationId: CID,
        start: {
          name: "Build",
          workspaceId: WS,
          leadSessionId: lead,
          settings: new ConstellationSettings({}),
        },
        operations: [
          PlanOperation.cases.Add.make({ task: review() }),
          PlanOperation.cases.Add.make({ task: task(A) }),
        ],
      }),
      ctx()
    )
  );

  let record: ConstellationRecord = foldDecision(undefined, plan);

  const dispatch = must(
    decideConstellation(
      record,
      C.Dispatch.make({ constellationId: CID, tasks: [{ taskId: SR, worker: NEW }] }),
      ctx({ attempts: [draft(SR1, "w1", ONE), draft(SR2, "w2", TWO)] })
    )
  );

  record = foldDecision(record, dispatch);

  const claim = new Claim({
    branch: "polaris/SR-2",
    head: "head",
    commits: [],
    receipts: [],
    notDone: [],
    followups: [],
    questions: [],
    outsideArea: [],
    decisions: [],
    summary: "Sibling findings",
  });

  const claimed = must(
    decideConstellation(
      record,
      C.WorkerClaim.make({ constellationId: CID, attemptId: W2, claim }),
      ctx({
        binding: { kind: "session", sessionId: TWO },
        claimProbe: { dirtyPaths: [], branch: claim.branch, head: claim.head },
      })
    )
  );

  const other = must(
    decideConstellation(
      undefined,
      C.Plan.make({
        constellationId: C2,
        start: {
          name: "Other",
          workspaceId: WS,
          leadSessionId: ONE,
          settings: new ConstellationSettings({}),
        },
        operations: [PlanOperation.cases.Add.make({ task: task(A) })],
      }),
      ctx()
    )
  );

  return [
    ...[LEAD, ONE, TWO].map((id) =>
      DomainEvent.cases.SessionCreated.make({ session: session(id) })
    ),
    DomainEvent.cases.SessionCreated.make({ session: session(SUB, ONE) }),
    DomainEvent.cases.SessionCreated.make({ session: session(LEAD_SUB, LEAD) }),
    DomainEvent.cases.SessionCreated.make({
      session: session(ORPHAN, SessionId.make("gone-parent")),
    }),
    ...plan,
    ...dispatch,
    ...claimed,
    ...other,
  ];
};

interface Target {
  readonly constellationId: ConstellationId;
  readonly attemptId: AttemptId;
  readonly taskId: TaskId;
  readonly revision: number;
}

/** One command per tag of the union: a tag added to it fails to compile here. */
const commands = {
  Plan: (t) =>
    C.Plan.make({
      constellationId: t.constellationId,
      operations: [PlanOperation.cases.Cancel.make({ taskId: t.taskId, revision: t.revision })],
    }),
  Dispatch: (t) =>
    C.Dispatch.make({
      constellationId: t.constellationId,
      tasks: [{ taskId: t.taskId, worker: NEW }],
    }),
  Review: (t) =>
    C.Review.make({
      constellationId: t.constellationId,
      attemptId: t.attemptId,
      revision: t.revision,
      action: ReviewAction.cases.Stop.make({ reason: "Enough" }),
    }),
  Answer: (t) =>
    C.Answer.make({
      constellationId: t.constellationId,
      action: AnswerAction.cases.Question.make({
        attemptId: t.attemptId,
        questionId: "q1",
        text: "Yes",
      }),
    }),
  LeadAsk: (t) =>
    C.LeadAsk.make({ constellationId: t.constellationId, text: "Which?", blocking: false }),
  Escalate: (t) =>
    C.Escalate.make({
      constellationId: t.constellationId,
      attemptId: t.attemptId,
      questionId: "q1",
    }),
  Message: (t) =>
    C.Message.make({
      constellationId: t.constellationId,
      target: MessageTarget.cases.Worker.make({ attemptId: t.attemptId }),
      text: "Look at auth.ts",
      amend: true,
    }),
  SetState: (t) =>
    C.SetState.make({
      constellationId: t.constellationId,
      action: SetConstellationStateAction.cases.HandOver.make({
        summary: "Yours",
        interrupt: false,
      }),
    }),
  Retarget: (t) => C.Retarget.make({ constellationId: t.constellationId, branch: "elsewhere" }),
  Note: (t) => C.Note.make({ constellationId: t.constellationId, taskId: t.taskId, text: "Psst" }),
  Loop: (t) =>
    C.Loop.make({
      constellationId: t.constellationId,
      taskId: t.taskId,
      action: LoopAction.cases.End.make({ reason: "Done" }),
    }),
  Inspect: (t) =>
    C.Inspect.make({
      constellationId: t.constellationId,
      attemptId: t.attemptId,
      inspectionId: "i1",
      verdict: "approve",
      reason: "Fine",
    }),
  WorkerBlock: (t) =>
    C.WorkerBlock.make({
      constellationId: t.constellationId,
      attemptId: t.attemptId,
      on: [],
      reason: "Wait",
    }),
  WorkerClaim: () => {
    throw new Error("not a Lead command");
  },
  WorkerAsk: () => {
    throw new Error("not a Lead command");
  },
  WorkerProgress: () => {
    throw new Error("not a Lead command");
  },
  WorkerPropose: () => {
    throw new Error("not a Lead command");
  },
  WorkerMessage: () => {
    throw new Error("not a Lead command");
  },
} satisfies {
  readonly [K in ConstellationCommand["_tag"]]: (t: Target) => ConstellationCommand;
};

/** A sibling's (valid and stale), the caller's own, one that doesn't exist, another graph's. */
const targets = (revision: number): ReadonlyArray<readonly [string, Target]> => [
  ["sibling", { constellationId: CID, attemptId: W2, taskId: SR2, revision }],
  [
    "sibling at a stale revision",
    { constellationId: CID, attemptId: W2, taskId: SR2, revision: 99 },
  ],
  ["its own pair's review", { constellationId: CID, attemptId: W1, taskId: SR, revision }],
  ["its own pair Task", { constellationId: CID, attemptId: W1, taskId: SR1, revision }],
  ["the Task beside the review", { constellationId: CID, attemptId: W1, taskId: A, revision }],
  [
    "a target that doesn't exist",
    {
      constellationId: ConstellationId.make("nope"),
      attemptId: AttemptId.make("w9"),
      taskId: A,
      revision: 0,
    },
  ],
  ["another graph it leads", { constellationId: C2, attemptId: W1, taskId: A, revision: 0 }],
];

const as = (sessionId: SessionId): ConstellationBinding => ({ kind: "session", sessionId });

const run = <A>(
  lead: SessionId,
  body: (prepared: Array<string>) => Effect.Effect<A, unknown, Constellations | EventStore>
) => {
  const prepared: Array<string> = [];

  const layer = Constellations.layer.pipe(
    Layer.provideMerge(EventStore.layerSqlite(":memory:")),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provide(
      Layer.succeed(ConstellationRuntime)({
        prepare: (_binding, command: ConstellationCommand) => {
          prepared.push(command._tag);

          return Effect.succeed({
            attempts: [],
            newLeadSessionId: null,
            claimProbe: { dirtyPaths: [], branch: "polaris/SR", head: "head" },
            recordedChecks: [],
          });
        },
        afterCommit: () => Effect.void,
        resumeWorking: () => Effect.void,
      })
    )
  );

  return Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;

      yield* store.commit({
        commandId: CommandId.make("seed"),
        decide: () => Effect.succeed(seed(lead)),
      });

      return yield* body(prepared);
    }).pipe(Effect.provide(layer))
  );
};

const revisionOf = Effect.gen(function* () {
  const model = yield* (yield* EventStore).model;

  return model.constellations.get(CID)!.graph.attempts.find((a) => a.id === W2)!.revision;
});

describe("a confined session leads nothing (V-428, V-429)", () => {
  test.each([
    ["the pair holding the Lead seat", ONE],
    ["a Subagent of that pair", SUB],
    ["an unfollowable Subagent chain", ORPHAN],
  ] as const)(
    "%s: every Lead command on every target gets one answer, with nothing prepared or committed",
    async (_who, caller) => {
      const outcome = await run(ONE, (prepared) =>
        Effect.gen(function* () {
          const graphs = yield* Constellations;
          const store = yield* EventStore;
          const before = (yield* store.model).constellations.get(CID)!.graph.revision;
          const answers = new Set<string>();
          let count = 0;

          for (const [, target] of targets(yield* revisionOf))
            for (const [tag, make] of Object.entries(commands)) {
              // Workers report through their own commands; its own worker note is tested below.
              if (tag.startsWith("Worker") || (tag === "Note" && target.taskId === SR1)) continue;

              const command = make(target);

              const error = yield* Effect.flip(
                graphs.command(as(caller), CommandId.make(`c${count++}`), command)
              );

              answers.add(JSON.stringify(error));
            }

          for (const name of [TWO, "pair-two", "w2", "nobody"])
            answers.add(
              JSON.stringify(yield* Effect.flip(graphs.resolve(as(caller), CID, "session", name)))
            );
          answers.add(
            JSON.stringify(yield* Effect.flip(graphs.resolve(as(caller), CID, "attempt", "w2")))
          );

          const after = (yield* store.model).constellations.get(CID)!.graph.revision;

          return { answers: [...answers], prepared: [...prepared], before, after };
        })
      );

      expect(outcome.answers).toHaveLength(1);
      expect(JSON.parse(outcome.answers[0]!)).toMatchObject({
        findings: [{ code: "E-SWEEP-INDEPENDENT" }],
        graph: null,
        revision: 0,
      });
      expect(outcome.answers[0]).not.toContain("pair-two");
      expect(outcome.prepared).toEqual([]);
      expect(outcome.after).toBe(outcome.before);
    }
  );

  test("its own worker note still lands on its own Task", async () => {
    const outcome = await run(ONE, () =>
      Effect.gen(function* () {
        const graphs = yield* Constellations;

        return yield* graphs.command(
          as(ONE),
          CommandId.make("note"),
          C.Note.make({ constellationId: CID, taskId: SR1, text: "Mine" })
        );
      })
    );

    expect(outcome.revision).toBeGreaterThan(0);
  });

  test("an unconfined Lead, its Subagent and the user still lead the sibling pair", async () => {
    const outcome = await run(LEAD, (prepared) =>
      Effect.gen(function* () {
        const graphs = yield* Constellations;
        const revision = yield* revisionOf;

        yield* graphs.command(
          as(LEAD),
          CommandId.make("n"),
          C.Note.make({ constellationId: CID, taskId: SR2, text: "Lead" })
        );

        const sub = yield* Effect.flip(
          graphs.command(
            as(LEAD_SUB),
            CommandId.make("m"),
            commands.Message({ constellationId: CID, attemptId: W2, taskId: SR2, revision })
          )
        );

        const resolved = yield* graphs.resolve(as(LEAD), CID, "session", "pair-two");

        yield* graphs.command(
          { kind: "user" },
          CommandId.make("s"),
          commands.Review({ constellationId: CID, attemptId: W2, taskId: SR2, revision })
        );

        return { resolved, sub: sub.findings.map((f) => f.code), prepared: [...prepared] };
      })
    );

    expect(outcome.resolved).toBe(TWO);
    expect(outcome.sub).not.toContain("E-SWEEP-INDEPENDENT");
    expect(outcome.prepared).toContain("Review");
  });

  test("the Lead resolves a running pair by id, and its private title like an unknown one (V-522)", async () => {
    const secret = "SQL injection in src/secret.ts";

    const outcome = await run(LEAD, () =>
      Effect.gen(function* () {
        const graphs = yield* Constellations;
        const store = yield* EventStore;

        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionRenamed.make({ sessionId: TWO, title: secret }),
            ]),
        });

        const refused = (name: string) =>
          Effect.map(Effect.flip(graphs.resolve(as(LEAD), CID, "session", name)), (error) =>
            JSON.stringify(error).replaceAll(name, "<title>")
          );

        return {
          secret: yield* refused(secret),
          unknown: yield* refused("no such title"),
          byId: yield* graphs.resolve(as(LEAD), CID, "session", TWO),
          byUser: yield* graphs.resolve({ kind: "user" }, CID, "session", secret),
        };
      })
    );

    expect(outcome.secret).toBe(outcome.unknown);
    expect([outcome.byId, outcome.byUser]).toEqual([TWO, TWO]);
  });

  test("the Lead can't place a pair Task on its own Subagent, before anything is prepared", async () => {
    const outcome = await run(LEAD, (prepared) =>
      Effect.gen(function* () {
        const graphs = yield* Constellations;

        const worker = WorkerPlacement.cases.Existing.make({ sessionId: LEAD_SUB });

        const onSubagent = yield* Effect.flip(
          graphs.command(
            as(LEAD),
            CommandId.make("place"),
            C.Dispatch.make({ constellationId: CID, tasks: [{ taskId: SR1, worker }] })
          )
        );

        return { onSubagent, prepared: [...prepared] };
      })
    );

    expect(outcome.onSubagent.findings).toMatchObject([
      { code: "E-SWEEP-INDEPENDENT", fix: "Dispatch the pair Task to a new session." },
    ]);
    expect(outcome.prepared).toEqual([]);
  });

  test("a sibling's Attempt carries no Claim revision or earlier head to a pair", async () => {
    const attempt = await run(ONE, () =>
      Effect.gen(function* () {
        const graphs = yield* Constellations;
        const result = yield* graphs.status(as(ONE), CID, true);

        return result.constellation!.attempts.find((a) => a.id === W2)!;
      })
    );

    expect(attempt.claimRevision ?? null).toBeNull();
    expect(attempt.claimConstellationRevision ?? null).toBeNull();
    expect(attempt.previousClaimHead ?? null).toBeNull();
  });

  test("the Lead still reads the sibling's Claim revision", async () => {
    const attempt = await run(LEAD, () =>
      Effect.gen(function* () {
        const graphs = yield* Constellations;
        const result = yield* graphs.status(as(LEAD), CID, true);

        return result.constellation!.attempts.find((a) => a.id === W2)!;
      })
    );

    expect(attempt.claimRevision).not.toBeNull();
    expect(attempt.claimConstellationRevision).not.toBeNull();
  });
});

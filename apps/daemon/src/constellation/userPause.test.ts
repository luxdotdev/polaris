/** Only the user ends a pause the user made, by every path (V-413, V-520, ENG-1640). */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor as ProtocolActor,
  CommandId,
  ConstellationCommand,
  ConstellationRpcs,
  type ConstellationState,
  DomainEvent,
  PersonId,
  PlanOperation,
  ReviewAction,
  SessionId,
  SetConstellationStateAction,
  ShareId,
  TaskDefinition,
  TaskId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect, Layer, Option } from "effect";
import { Headers } from "effect/http";
import { Rpc } from "effect/rpc";
import { RequestId } from "effect/rpc/RpcMessage";
import { decideConstellation } from "../engine/constellation.ts";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";
import {
  apply,
  CID as GRAPH,
  claimed,
  draft,
  ctx,
  dispatched,
  foldDecision,
  LEAD as GRAPH_LEAD,
  planned,
  task,
} from "../engine/constellation.testing.ts";
import { attachConstellation } from "../harness/constellation/attachment.ts";
import { McpBinding } from "../mcp/binding.ts";
import { CID, HOST, LEAD, runtime, seed, WS } from "../mcp/tools/eval.fixture.ts";
import { McpTokens } from "../mcp/tokens.ts";
import { scopedTempDir } from "../platform/tempDir.testing.ts";
import { RequestShare } from "../shares/connection.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { EventStore } from "../store/EventStore.ts";
import { type Actor, authorize, ConnectionActor } from "../transport/actor.ts";
import { acceptFindings } from "./attempts.ts";
import { ConstellationDefaultsPath } from "./defaults.ts";
import { ConstellationRpcHandlers } from "./rpc.ts";
import { ConstellationOwner, ConstellationRuntime } from "./runtime.ts";
import { Constellations } from "./service.ts";
import { ConstellationStatsService } from "./stats/index.ts";

const A = SetConstellationStateAction.cases;

const C = ConstellationCommand.cases;

const FINAL = TaskId.make("A");

const user: ConstellationBinding = { kind: "user" };

const teammateActor = ProtocolActor.cases.Teammate.make({
  shareId: ShareId.make("share-review"),
  personId: PersonId.make("person-review"),
  name: "Taylor",
});

const teammate: ConstellationBinding = { kind: "user", actor: teammateActor };

// ── The decision ────────────────────────────────────────────────────────────

const lead: ConstellationBinding = { kind: "session", sessionId: GRAPH_LEAD };

const set = (action: SetConstellationStateAction) =>
  C.SetState.make({ constellationId: GRAPH, action });

const running = () => apply(planned([task()]), set(A.Resume.make({})));

/** A pause from before the event said who paused it. */
const legacyPause = () => {
  const record = running();

  return foldDecision(record, [
    DomainEvent.cases.ConstellationStateChanged.make({
      constellationId: GRAPH,
      revision: record.graph.revision + 1,
      state: "paused",
    }),
  ]);
};

const pausedBy = (binding: ConstellationBinding) =>
  apply(running(), set(A.Pause.make({})), ctx({ binding }));

test.each([
  { name: "the user paused, the Lead ends it", record: () => pausedBy(user), by: lead, ok: false },
  { name: "the user paused, the user ends it", record: () => pausedBy(user), by: user, ok: true },
  { name: "the Lead paused, the Lead ends it", record: () => pausedBy(lead), by: lead, ok: true },
  { name: "the Lead paused, the user ends it", record: () => pausedBy(lead), by: user, ok: true },
  { name: "nobody recorded it, the Lead ends it", record: legacyPause, by: lead, ok: false },
  { name: "nobody recorded it, the user ends it", record: legacyPause, by: user, ok: true },
])("$name, by Resume or Complete: $ok", ({ record, by, ok }) => {
  const paused = record();

  expect(paused.graph.state).toBe("paused");

  for (const [action, ended] of [
    [A.Resume.make({}), "running"],
    [A.Complete.make({}), "completed"],
  ] as const) {
    const decision = decideConstellation(paused, set(action), ctx({ binding: by }));
    const codes = decision.rejection?.findings.map((f) => f.code) ?? [];

    expect(codes).toEqual(ok ? [] : ["E-AUTHORITY"]);
    expect(foldDecision(paused, decision.events).graph.state).toBe(ok ? ended : "paused");
  }
});

test.each([
  { from: "Lead", record: () => pausedBy(lead) },
  { from: "legacy", record: legacyPause },
])("the owner takes over a $from pause without resuming work", ({ record }) => {
  const before = record();
  const pause = set(A.Pause.make({}));
  const takeover = decideConstellation(before, pause, ctx({ binding: user }));

  expect(takeover.rejection).toBeNull();
  expect(takeover.events).toEqual([
    DomainEvent.cases.ConstellationStateChanged.make({
      constellationId: GRAPH,
      revision: before.graph.revision + 1,
      state: "paused",
      by: "user",
    }),
  ]);

  const after = foldDecision(before, takeover.events);
  expect(after.graph).toMatchObject({ state: "paused", pausedBy: "user" });
  expect(decideConstellation(after, pause, ctx({ binding: user }))).toEqual({
    events: [],
    rejection: null,
  });
  expect(decideConstellation(after, pause, ctx({ binding: lead })).events).toEqual([]);
  expect(
    decideConstellation(after, set(A.Resume.make({})), ctx({ binding: lead })).rejection
      ?.findings[0]?.code
  ).toBe("E-AUTHORITY");
});

test.each(["review", "blocked"] as const)(
  "the Lead and a Teammate cannot send back a %s Attempt during the user's pause",
  (state) => {
    const started = dispatched();
    const attempt = started.graph.attempts.at(-1)!;

    const ready =
      state === "review"
        ? claimed(started)
        : apply(
            started,
            C.WorkerBlock.make({
              constellationId: GRAPH,
              attemptId: attempt.id,
              on: [],
              reason: "Waiting for the Lead",
            }),
            ctx({ binding: { kind: "session", sessionId: attempt.sessionId } })
          );

    const paused = apply(ready, set(A.Pause.make({})));
    const current = paused.graph.attempts.at(-1)!;

    const command = C.Review.make({
      constellationId: GRAPH,
      attemptId: current.id,
      revision: current.revision,
      action: ReviewAction.cases.SendBack.make({
        reason: "Revise the change",
        mergeConflictBase: null,
        worker: WorkerPlacement.cases.New.make({ hostId: paused.graph.hostId }),
      }),
    });

    const preparation = {
      attempts: [draft(current.taskId, "a2", SessionId.make("replacement-worker"))],
    };

    for (const binding of [lead, teammate]) {
      const decision = decideConstellation(paused, command, ctx({ ...preparation, binding }));

      expect(decision.rejection?.findings[0]?.code).toBe("E-AUTHORITY");
      const who = binding === teammate ? "owner" : "user";
      expect(decision.rejection?.findings[0]?.fix).toContain(`ask the ${who} to resume`);
      expect(decision.events).toEqual([]);
      expect(foldDecision(paused, decision.events).graph.attempts.map((a) => a.state)).toEqual([
        state,
      ]);
    }

    const leadPaused = apply(ready, set(A.Pause.make({})), ctx({ binding: lead }));
    const own = decideConstellation(leadPaused, command, ctx({ ...preparation, binding: lead }));

    expect(own.rejection?.findings[0]?.code).toBe("E-STATE");
    expect(own.events).toEqual([]);
    expect(apply(paused, command, ctx(preparation)).graph.attempts.map((a) => a.state)).toEqual([
      "rejected",
      "working",
    ]);
  }
);

describe("accepting the final Task, which completes the Constellation (V-520)", () => {
  const inReview = (inspect: TaskDefinition["inspect"] = null) =>
    claimed(
      dispatched(
        planned([
          new TaskDefinition({
            id: FINAL,
            title: FINAL,
            brief: "Wrap up",
            kind: "task",
            final: true,
            inspect,
          }),
        ])
      )
    );

  const pausedIn = (record: ConstellationRecord, by: ConstellationBinding) =>
    apply(record, set(A.Pause.make({})), ctx({ binding: by }));

  const accept = (record: ConstellationRecord) => {
    const attempt = record.graph.attempts.at(-1)!;

    return C.Review.make({
      constellationId: GRAPH,
      attemptId: attempt.id,
      revision: attempt.revision,
      action: ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] }),
    });
  };

  test.each([
    { name: "the user's pause, the Lead", pause: user, by: lead, ok: false },
    { name: "the user's pause, the user", pause: user, by: user, ok: true },
    { name: "the user's pause, a Teammate", pause: user, by: teammate, ok: false },
    { name: "the Lead's pause, the Lead", pause: lead, by: lead, ok: true },
  ])("$name: $ok, before anything is merged and in the decision", ({ pause, by, ok }) => {
    const paused = pausedIn(inReview(), pause);
    const decision = decideConstellation(paused, accept(paused), ctx({ binding: by }));
    const expected = ok ? [] : ["E-AUTHORITY"];

    expect(acceptFindings(paused, accept(paused), by).map((f) => f.code)).toEqual(expected);
    expect(decision.rejection?.findings.map((f) => f.code) ?? []).toEqual(expected);
    expect(foldDecision(paused, decision.events).graph.state).toBe(ok ? "completed" : "paused");
  });

  test("the Lead still accepts a Task that isn't final", () => {
    const paused = pausedIn(claimed(dispatched(planned([task()]))), user);
    const accepted = apply(paused, accept(paused), ctx({ binding: lead }));

    expect(accepted.graph.state).toBe("paused");
    expect(accepted.graph.attempts.at(-1)!.state).toBe("accepted");
  });

  test("an Inspector's granted approval leaves the accept to the Lead and the pause as it is", () => {
    const paused = pausedIn(inReview({ accept: true }), user);
    const attempt = paused.graph.attempts.at(-1)!;

    const after = apply(
      paused,
      C.Inspect.make({
        constellationId: GRAPH,
        attemptId: attempt.id,
        inspectionId: attempt.inspection!.id,
        verdict: "approve",
        reason: "Reads right.",
      }),
      ctx({
        binding: { kind: "session", sessionId: attempt.inspection!.sessionId },
        inspectorMerge: { refusal: null },
      })
    );

    expect(after.graph.state).toBe("paused");
    expect(after.graph.attempts.at(-1)!).toMatchObject({
      state: "review",
      inspection: { state: "approved" },
    });
  });
});

test("a new Lead doesn't inherit the right to resume, and a later pause records its own author", () => {
  const next = SessionId.make("new-lead");

  const handed = apply(
    pausedBy(user),
    set(A.HandOver.make({ summary: "continue", interrupt: false })),
    ctx({ newLeadSessionId: next })
  );

  const asNext = ctx({ binding: { kind: "session", sessionId: next } });

  expect(
    decideConstellation(handed, set(A.Resume.make({})), asNext).rejection?.findings[0]?.code
  ).toBe("E-AUTHORITY");

  const again = apply(apply(handed, set(A.Resume.make({}))), set(A.Pause.make({})), asNext);

  expect(apply(again, set(A.Resume.make({})), asNext).graph.state).toBe("running");
});

// ── The paths an agent has ──────────────────────────────────────────────────

const world = Effect.fnUntraced(function* () {
  const root = yield* scopedTempDir("polaris-pause-", { short: true });

  const base = Constellations.layer.pipe(
    Layer.provideMerge(
      Layer.effect(ConstellationRuntime, runtime(root, [])).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            EventStore.layerSqlite(join(root, "store.sqlite")),
            McpTokens.layer(join(root, "tokens.sqlite"))
          )
        )
      )
    ),
    Layer.provideMerge(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provideMerge(Layer.succeed(ConstellationDefaultsPath)(join(root, "defaults.json"))),
    Layer.provideMerge(
      Layer.succeed(ConstellationStatsService)({ get: () => Effect.die("no stats here") })
    )
  );

  const services = yield* Layer.build(ConstellationRpcHandlers.pipe(Layer.provideMerge(base)));

  return yield* Effect.gen(function* () {
    yield* seed(root);
    const graphs = yield* Constellations;
    const store = yield* EventStore;
    const setState = yield* ConstellationRpcs.accessHandler("constellation.set_state");
    let commands = 0;

    /** `constellation.set_state` as the transport hands it over from this connection. */
    const rpc = (actor: Actor, action: SetConstellationStateAction) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(
          Effect.suspend(() => {
            const answer = setState(
              { commandId: CommandId.make(`rpc-${++commands}`), constellationId: CID, action },
              {
                client: new Rpc.ServerClient(1).annotate(ConnectionActor, actor),
                requestId: RequestId("1"),
                headers: Headers.empty,
              }
            );

            return Effect.isEffect(answer) ? answer : Effect.succeed(answer);
          })
        );

        return result;
      });

    const state = Effect.map(
      store.model,
      (model): ConstellationState | undefined => model.constellations.get(CID)?.graph.state
    );

    yield* graphs.command(
      { kind: "session", sessionId: LEAD },
      CommandId.make("plan"),
      C.Plan.make({
        constellationId: CID,
        start: { name: "Eval", workspaceId: WS, leadSessionId: LEAD },
        operations: [PlanOperation.cases.Add.make({ task: task() })],
      })
    );
    yield* rpc({ kind: "user" }, A.Resume.make({}));
    yield* rpc({ kind: "user" }, A.Pause.make({}));
    expect(yield* state).toBe("paused");

    const attachment = yield* attachConstellation(
      McpBinding.cases.Lead.make({ constellationId: CID, sessionId: LEAD }),
      "http://127.0.0.1:1",
      graphs
    );

    const tool = attachment.tools.find((t) => t.name === "set_state")!;

    return { rpc, state, tool };
  }).pipe(Effect.provide(services));
});

const run = <A, E>(effect: Effect.Effect<A, E, import("effect").Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

test("a shared request retains its Teammate authority at the lifecycle RPC", () =>
  run(
    Effect.gen(function* () {
      const { rpc, state } = yield* world();

      const result = yield* rpc({ kind: "user" }, A.Resume.make({})).pipe(
        Effect.provideService(RequestShare, {
          actor: teammateActor,
          grant: ["read", "turn"],
          role: "contributor",
        })
      );

      expect(result).toHaveProperty("failure.findings.0.code", "E-AUTHORITY");
      expect(yield* state).toBe("paused");
    })
  ));

test.each(["Resume", "Complete"] as const)(
  "the Lead's set_state tool can't %s the user's pause, and says who can",
  (action) =>
    run(
      Effect.gen(function* () {
        const { tool, state } = yield* world();
        const refused = yield* Effect.promise(() => tool.call({ action: A[action].make({}) }));

        expect(refused.isError).toBe(true);
        expect(JSON.stringify(refused)).toContain("only the user can resume it");
        expect(yield* state).toBe("paused");
      })
    )
);

test.each<{ name: string; actor: Actor }>([
  { name: "the Lead's", actor: { kind: "agentSession", sessionId: LEAD } },
  { name: "another agent's", actor: { kind: "agentSession", sessionId: SessionId.make("other") } },
  { name: "a shared server's", actor: { kind: "agentUnattributed", harnessServer: "Codex" } },
])(
  "$name connection (its CLI) can't resume it over the RPC, behind the gate or past it",
  ({ actor }) =>
    run(
      Effect.gen(function* () {
        const { rpc, state } = yield* world();

        const gate = yield* Effect.option(
          authorize(actor, ["read", "comment", "start", "turn", "approve"], {
            rpc: "constellation.set_state",
            command: null,
          })
        );

        expect(Option.isNone(gate)).toBe(true);
        expect(yield* rpc(actor, A.Resume.make({}))).toHaveProperty(
          "failure.findings.0.code",
          "E-AUTHORITY"
        );
        expect(yield* state).toBe("paused");

        yield* rpc({ kind: "user" }, A.Resume.make({}));
        expect(yield* state).toBe("running");
      })
    )
);

/** Only the user resumes a Constellation the user paused, by every path (V-413, ENG-1640). */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  CommandId,
  ConstellationCommand,
  ConstellationRpcs,
  type ConstellationState,
  DomainEvent,
  PlanOperation,
  SessionId,
  SetConstellationStateAction,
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
  ctx,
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
import { EventStore } from "../store/EventStore.ts";
import { type Actor, authorize, ConnectionActor } from "../transport/actor.ts";
import { ConstellationDefaultsPath } from "./defaults.ts";
import { ConstellationRpcHandlers } from "./rpc.ts";
import { ConstellationOwner, ConstellationRuntime } from "./runtime.ts";
import { Constellations } from "./service.ts";
import { ConstellationStatsService } from "./stats/index.ts";

const A = SetConstellationStateAction.cases;

const C = ConstellationCommand.cases;

const user: ConstellationBinding = { kind: "user" };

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
  { name: "the user paused, the Lead resumes", record: () => pausedBy(user), by: lead, ok: false },
  { name: "the user paused, the user resumes", record: () => pausedBy(user), by: user, ok: true },
  { name: "the Lead paused, the Lead resumes", record: () => pausedBy(lead), by: lead, ok: true },
  { name: "the Lead paused, the user resumes", record: () => pausedBy(lead), by: user, ok: true },
  { name: "nobody recorded it, the Lead resumes", record: legacyPause, by: lead, ok: false },
  { name: "nobody recorded it, the user resumes", record: legacyPause, by: user, ok: true },
])("$name: $ok", ({ record, by, ok }) => {
  const paused = record();
  const decision = decideConstellation(paused, set(A.Resume.make({})), ctx({ binding: by }));

  expect(paused.graph.state).toBe("paused");
  expect(decision.rejection?.findings.map((f) => f.code) ?? []).toEqual(ok ? [] : ["E-AUTHORITY"]);
  expect(foldDecision(paused, decision.events).graph.state).toBe(ok ? "running" : "paused");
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

test("the Lead's set_state tool can't resume the user's pause, and says who can", () =>
  run(
    Effect.gen(function* () {
      const { tool, state } = yield* world();
      const refused = yield* Effect.promise(() => tool.call({ action: A.Resume.make({}) }));

      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused)).toContain("only the user can resume it");
      expect(yield* state).toBe("paused");
    })
  ));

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

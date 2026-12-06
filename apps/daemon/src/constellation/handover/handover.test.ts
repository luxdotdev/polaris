import { expect, test } from "bun:test";
import {
  CommandId,
  ConstellationEvent,
  DomainEvent,
  MessageTarget,
  SetConstellationStateAction,
  TurnItem,
  PlanOperation,
  AttemptCause,
  AttemptId,
  WorkerPlacement,
  Starter,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { C, CID, LEAD, G, draft, task, ctx } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "../delivery/index.ts";
import {
  setup,
  world,
  WORKER,
  STANDALONE,
  finish,
  send,
  signal,
  wait,
} from "../delivery/testing.ts";

const handover = (summary = "Focus on the Gate", interrupt = false) =>
  C.SetState.make({
    constellationId: CID,
    action: SetConstellationStateAction.cases.HandOver.make({ summary, interrupt }),
  });

const cid = () => CommandId.make(crypto.randomUUID());

test("a handover to fx is refused before queuing a Lead change", async () => {
  const w = world(":memory:");
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const graphs = yield* Constellations;

      const result = yield* Effect.flip(
        graphs.command(
          { kind: "user" },
          cid(),
          C.SetState.make({
            constellationId: CID,
            action: SetConstellationStateAction.cases.HandOver.make({
              summary: "",
              interrupt: false,
              selection: { harness: "fx" },
            }),
          })
        )
      );

      expect(result.findings[0]?.code).toBe("E-HARNESS");
      expect(result.findings[0]?.fix).toContain("Codex");
      const record = (yield* store.model).constellations.get(CID);
      expect(record?.graph.leadSessionId).toBe(LEAD);
      expect(record?.handoverRequest).toBeNull();
    })
  );
});

const completeSummary = Effect.fnUntraced(function* (turn: import("@polaris/protocol").Turn) {
  if (!turn.prompt.startsWith("Write a compact handover")) return;
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: turn.sessionId,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({
            id: "summary",
            text: "The implementation is ready; review the Gate.",
          }),
        }),
      ]),
  });
  yield* finish(turn.sessionId).pipe(Effect.orDie);
});

test("the incoming Lead header retains the worker's stopped-after-nudge line", async () => {
  const w = world(":memory:", { onRun: (turn) => completeSummary(turn).pipe(Effect.orDie) });
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* send(WORKER);
      const store = yield* EventStore;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* finish(WORKER);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      const model = yield* store.model;
      const nudged = model.constellations.get(CID)!.graph.attempts[0]!.nudgedAt!;
      const turn = model.sessions.get(WORKER)!.turns.find((t) => t.status === "working")!;

      yield* TestClock.setTime(Date.parse(nudged) + 1);
      yield* signal(WORKER, {
        type: "harness.turnEnded",
        turnId: turn.id,
        status: "completed",
        at: new Date(Date.parse(nudged) + 1).toISOString(),
        checkpoint: null,
        error: null,
      });
      yield* wait(() =>
        Effect.map(store.model, (m) =>
          m.constellations
            .get(CID)!
            .graph.pendingNotifications.some((n) => Predicate.isTagged(n.item, "Stopped"))
        )
      );
      yield* (yield* Constellations).command({ kind: "user" }, cid(), handover());
      yield* wait(() => Effect.succeed(w.turns.length === 3));
      expect(w.turns[2]!.prompt).toContain("Stopped without claiming · nudged once");
    })
  );
});

test("Lead self-call queues without blocking; boundary runs one summary, then atomically archives and switches", async () => {
  const w = world(":memory:", { onRun: (turn) => completeSummary(turn).pipe(Effect.orDie) });
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const graphs = yield* Constellations;
      const delivery = yield* ConstellationDelivery;
      yield* send(LEAD);
      yield* delivery.start();
      yield* graphs.command({ kind: "session", sessionId: LEAD }, cid(), handover());
      const before = (yield* store.model).constellations.get(CID)!;
      expect(before.graph.leadSessionId).toBe(LEAD);
      expect(before.handoverRequest).not.toBeNull();
      expect(w.turns).toHaveLength(0);
      yield* finish(LEAD);
      yield* wait(() => Effect.succeed(w.turns.length === 2));
      const model = yield* store.model;
      const record = model.constellations.get(CID)!;
      expect(record.graph.leadSessionId).not.toBe(LEAD);
      expect(record.handoverRequest).toBeNull();
      expect(model.sessions.get(LEAD)!.session.state).toBe("archived");
      expect(model.sessions.get(record.graph.leadSessionId)!.session.cwd).toBe(
        model.sessions.get(LEAD)!.session.cwd
      );
      expect(model.sessions.get(record.graph.leadSessionId)!.session.model).toBe("gpt-6.1-sol");
      expect(record.graph.attempts[0]!.sessionId).toBe(WORKER);
      expect(record.handovers[0]!.summary).toContain("review the Gate");
      expect(w.turns[1]!.prompt).toContain("Settings:");
      expect(w.turns[1]!.prompt).toContain("Existing workers continue");
      expect(w.retired).toEqual([LEAD]);
    })
  );
});

test("Hand over now interrupts the old Turn; a failed summary still supplies all in-transit messages", async () => {
  const w = world(":memory:", {
    canSteer: false,
    onRun: (turn) =>
      turn.prompt.startsWith("Write a compact handover")
        ? finish(turn.sessionId, "failed").pipe(Effect.orDie)
        : Effect.void,
  });

  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const graphs = yield* Constellations;
      yield* send(LEAD);
      yield* send(WORKER);
      yield* graphs.command(
        { kind: "user" },
        cid(),
        C.Message.make({
          constellationId: CID,
          target: MessageTarget.cases.Worker.make({
            attemptId: (yield* store.model).constellations.get(CID)!.graph.attempts[0]!.id,
          }),
          text: "Keep this pending",
        })
      );
      yield* (yield* ConstellationDelivery).start();
      yield* graphs.command({ kind: "user" }, cid(), handover("", true));
      yield* wait(() => Effect.succeed(w.turns.length === 2));
      expect(w.turns[1]!.prompt).toContain("Keep this pending");
      expect(w.turns[1]!.prompt).toContain("could not provide a summary");
      expect((yield* store.model).constellations.get(CID)!.messages.size).toBe(1);
    })
  );
});

test("a superseded request cannot change the Lead; only the latest summary is used", async () => {
  const w = world(":memory:", { onRun: (turn) => completeSummary(turn).pipe(Effect.orDie) });
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const graphs = yield* Constellations;
      yield* send(LEAD);
      yield* (yield* ConstellationDelivery).start();
      yield* graphs.command({ kind: "user" }, cid(), handover("Old focus"));
      const old = (yield* store.model).constellations.get(CID)!.handoverRequest!.requestId;
      yield* graphs.command({ kind: "user" }, cid(), handover("Latest focus"));
      const latest = (yield* store.model).constellations.get(CID)!.handoverRequest!.requestId;
      expect(latest).not.toBe(old);
      yield* finish(LEAD);
      yield* wait(() => Effect.succeed(w.turns.length === 2));
      expect(w.turns[0]!.prompt).toContain("Latest focus");
      expect((yield* store.model).constellations.get(CID)!.handovers).toHaveLength(1);
    })
  );
});

test("handover stops the active Gate atomically, preserves workers, and its next Attempt supersedes it", async () => {
  const w = world(":memory:", { onRun: (turn) => completeSummary(turn).pipe(Effect.orDie) });
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const graphs = yield* Constellations;
      yield* graphs.command(
        { kind: "user" },
        cid(),
        C.Plan.make({
          constellationId: CID,
          operations: [PlanOperation.cases.Add.make({ task: task(G, [], "gate") })],
        })
      );

      const dispatch = (sessionId: import("@polaris/protocol").SessionId, id: string) =>
        store.commit({
          commandId: null,
          decide: (model) => {
            const decision = decideConstellation(
              model.constellations.get(CID),
              C.Dispatch.make({
                constellationId: CID,
                tasks: [{ taskId: G, worker: WorkerPlacement.cases.Existing.make({ sessionId }) }],
              }),
              ctx({ attempts: [draft(G, id, sessionId)], now: new Date().toISOString() })
            );

            return decision.rejection === null
              ? Effect.succeed(decision.events)
              : Effect.fail(decision.rejection);
          },
        });

      yield* dispatch(LEAD, "gate-1");
      yield* send(LEAD);
      yield* (yield* ConstellationDelivery).start();
      yield* graphs.command({ kind: "session", sessionId: LEAD }, cid(), handover());
      yield* wait(() =>
        Effect.map(store.model, (m) => m.constellations.get(CID)!.graph.leadSessionId !== LEAD)
      );
      const graph = (yield* store.model).constellations.get(CID)!;
      expect(graph.graph.attempts.find((a) => a.id === "gate-1")!.state).toBe("lost");
      expect(graph.graph.attempts[0]!.sessionId).toBe(WORKER);
      expect(graph.graph.attempts[0]!.state).toBe("working");
      expect(w.turns.at(-1)!.prompt).toContain("Gate G was in progress at handover: re-run it");

      const events = yield* store.readConstellationEvents({
        after: 0,
        upTo: (yield* store.model).sequence,
        constellationId: CID,
      });

      const stop = events.find((e) => Predicate.isTagged(e.event, "AttemptSettled"))!;
      const changed = events.find((e) => Predicate.isTagged(e.event, "LeadChanged"))!;
      expect(stop.occurredAt).toBe(changed.occurredAt);
      expect(stop.sequence).toBeLessThan(changed.sequence);
      yield* dispatch(graph.graph.leadSessionId, "gate-2");
      const next = (yield* store.model).constellations.get(CID)!.graph.attempts.at(-1)!;
      expect(next.cause).toEqual(
        AttemptCause.cases.Superseded.make({ ref: AttemptId.make("gate-1") })
      );
    })
  );
});

const attachNavigator = Effect.fnUntraced(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        ConstellationEvent.cases.NavigatorAttached.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          sessionId: STANDALONE,
        }),
      ]),
  });
});

test("a Navigator-requested handover keeps the Navigator attached, and the new Lead is its", async () => {
  const w = world(":memory:", { onRun: (turn) => completeSummary(turn).pipe(Effect.orDie) });
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* attachNavigator();
      const store = yield* EventStore;
      const graphs = yield* Constellations;
      yield* send(LEAD);
      yield* (yield* ConstellationDelivery).start();

      const asWorker = yield* Effect.flip(
        graphs.command({ kind: "session", sessionId: WORKER }, cid(), handover())
      );

      expect(asWorker.findings.map((f) => f.code)).toContain("E-AUTHORITY");
      yield* graphs.command({ kind: "session", sessionId: STANDALONE }, cid(), handover());
      expect((yield* store.model).constellations.get(CID)!.handoverRequest!.from).toBe(LEAD);
      yield* finish(LEAD);
      yield* wait(() =>
        Effect.map(store.model, (m) => m.constellations.get(CID)!.graph.leadSessionId !== LEAD)
      );
      const model = yield* store.model;
      const graph = model.constellations.get(CID)!.graph;
      expect(graph.navigatorSessionId).toBe(STANDALONE);
      expect(model.sessions.get(LEAD)!.session.state).toBe("archived");
      expect(model.sessions.get(graph.leadSessionId)!.session.starter).toEqual(
        Starter.cases.AgentSession.make({ sessionId: STANDALONE })
      );
      expect(model.sessions.get(STANDALONE)!.session.state).not.toBe("archived");
      expect(w.retired).toEqual([LEAD]);
    })
  );
});

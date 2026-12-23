import { expect, test } from "bun:test";
import {
  CheckReceipt,
  Claim,
  CommandId,
  ConstellationQuestion,
  ConstellationEvent,
  DomainEvent,
  MessageTarget,
  ReviewAction,
  SessionId,
  SetConstellationStateAction,
  TurnItem,
  TurnId,
  TaskDefinition,
  PlanOperation,
  AttemptCause,
  AttemptId,
  WorkerPlacement,
  Starter,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Predicate, Struct } from "effect";
import { TestClock } from "effect/testing";
import {
  A,
  B,
  AT,
  C,
  CID,
  HOST,
  LEAD,
  G,
  draft,
  report,
  task,
  ctx,
} from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { CommitResult, EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/patch.ts";
import { Constellations } from "../service.ts";
import { ConstellationOwner } from "../runtime.ts";
import { committedEvent, turnRuns } from "../events.testing.ts";
import { performHandover } from "./index.ts";
import { ConstellationDelivery } from "../delivery/index.ts";
import {
  setup,
  world,
  WORKER,
  STANDALONE,
  finish,
  send,
  session,
  signal,
} from "../delivery/testing.ts";

const handover = (summary = "Focus on the Gate", interrupt = false) =>
  C.SetState.make({
    constellationId: CID,
    action: SetConstellationStateAction.cases.HandOver.make({ summary, interrupt }),
  });

const cid = () => CommandId.make(crypto.randomUUID());

test("handover from Claude infers Codex for a retired Daybreak Model", async () => {
  const w = world(":memory:", { onRun: (turn) => completeSummary(turn).pipe(Effect.orDie) });
  await w.run(
    Effect.gen(function* () {
      yield* setup(undefined, "codex", [task()], WORKER, "claude");
      yield* (yield* Constellations).command(
        { kind: "user" },
        cid(),
        C.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.HandOver.make({
            summary: "Continue",
            interrupt: false,
            selection: { model: "daybreak-blue" },
          }),
        })
      );
      const store = yield* EventStore;
      const request = (yield* store.model).constellations.get(CID)!.handoverRequest!;
      expect(request.from).toBe(LEAD);
      yield* performHandover(CID, request.requestId).pipe(
        Effect.provideService(ConstellationOwner, HOST)
      );
      const model = yield* store.model;
      const incoming = model.constellations.get(CID)!.graph.leadSessionId;
      expect(incoming).not.toBe(LEAD);
      expect(model.sessions.get(incoming)?.session.harness).toBe("codex");
    })
  );
});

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

const completeSummary = Effect.fnUntraced(function* (
  turn: import("@polaris/protocol").Turn,
  text: string = "The implementation is ready; review the Gate."
) {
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
            text,
          }),
        }),
      ]),
  });
  yield* finish(turn.sessionId).pipe(Effect.orDie);
});

const workerTextFixture = {
  claim: "Sample Claim narrative",
  receipt: "Sample check output",
  question: "Sample question about the fixture",
  proposal: "Sample additional work",
  peer: "Sample peer update",
};

const seedWorkerText = Effect.fnUntraced(function* () {
  const store = yield* EventStore;
  const graphs = yield* Constellations;
  const attemptId = draft().id;
  const worker = { kind: "session", sessionId: WORKER } as const;
  const fields = { constellationId: CID, attemptId };
  yield* graphs.command(
    worker,
    cid(),
    C.WorkerPropose.make({
      ...fields,
      task: new TaskDefinition({
        id: B,
        kind: "task",
        title: "Additional work",
        brief: workerTextFixture.proposal,
      }),
    })
  );
  yield* graphs.command(
    worker,
    cid(),
    C.WorkerClaim.make({
      ...fields,
      claim: new Claim({
        ...Struct.omit(report(undefined, undefined, workerTextFixture.claim), ["receipts"]),
        receipts: [
          CheckReceipt.cases.Reported.make({
            label: "Example check",
            text: workerTextFixture.receipt,
          }),
        ],
      }),
    })
  );
  yield* graphs.command(
    worker,
    cid(),
    C.WorkerAsk.make({
      ...fields,
      question: new ConstellationQuestion({
        id: "q1",
        to: "lead",
        text: workerTextFixture.question,
        blocking: true,
      }),
    })
  );
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        ConstellationEvent.cases.PeerMessage.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          from: attemptId,
          to: attemptId,
          text: workerTextFixture.peer,
        }),
      ]),
  });
});

const runHeader = Effect.fnUntraced(function* () {
  const store = yield* EventStore;
  const graphs = yield* Constellations;
  yield* graphs.command({ kind: "user" }, cid(), handover());
  const queued = (yield* store.model).constellations.get(CID)!.handoverRequest!;
  yield* performHandover(CID, queued.requestId).pipe(
    Effect.provideService(ConstellationOwner, HOST)
  );

  return (yield* store.model).constellations.get(CID)!.graph.leadSessionId;
});

test.each([
  { fenceWorker: false, fenceLead: false },
  { fenceWorker: true, fenceLead: false },
  { fenceWorker: true, fenceLead: true },
])(
  "Handover keeps workflow state (Worker fenced: $fenceWorker, old Lead fenced: $fenceLead)",
  async ({ fenceWorker, fenceLead }) => {
    const w = world(":memory:", { onRun: (turn) => completeSummary(turn).pipe(Effect.orDie) });
    await w.run(
      Effect.gen(function* () {
        yield* setup();
        const store = yield* EventStore;
        const graphs = yield* Constellations;
        const privacy = store.memoryPrivacy;
        privacy.bindShares(Effect.succeed([]));

        if (fenceWorker) yield* privacy.serialize(privacy.recordExposure(WORKER));

        if (fenceLead) yield* privacy.serialize(privacy.recordExposure(LEAD));
        yield* seedWorkerText();
        const target = MessageTarget.cases.Worker.make({ attemptId: draft().id });

        for (const kind of ["lead", "user"] as const) {
          yield* graphs.command(
            kind === "lead" ? { kind: "session", sessionId: LEAD } : { kind: "user" },
            cid(),
            C.Message.make({ constellationId: CID, target, text: `${kind} handover note` })
          );
        }

        yield* graphs.command(
          { kind: "session", sessionId: LEAD },
          cid(),
          C.Plan.make({
            constellationId: CID,
            operations: [
              PlanOperation.cases.Add.make({
                task: new TaskDefinition({
                  id: G,
                  kind: "task",
                  title: "Handover task description",
                  brief: "Check the plan",
                  deps: [A],
                }),
              }),
            ],
          })
        );
        const incoming = yield* runHeader();
        const prompt = w.prompts[1]!;
        expect(prompt).toContain("user handover note");
        expect(prompt.includes("lead handover note")).toBe(!fenceLead);
        expect(prompt.includes("Handover task description")).toBe(!fenceLead);
        const { name } = (yield* store.model).constellations.get(CID)!.graph;
        const title = (yield* store.model).sessions.get(incoming)?.session.title;
        expect(prompt.includes(`Polaris handover · ${name} · `)).toBe(!fenceLead);
        expect(title).toBe(fenceLead ? "Constellation · Lead" : `${name} · Lead`);
        expect(prompt).toContain("Claim head");
        expect(prompt).toContain("Question q1 · A · to lead · blocking");
        expect(prompt).toContain('"from":"a1","to":"a1"');
        expect(prompt).toContain("The implementation is ready; review the Gate.");
        expect(privacy.exposed(incoming)).toBe(fenceLead);
        expect((yield* store.model).sessions.get(incoming)?.turns[0]?.prompt).toBe(prompt);

        for (const text of Object.values(workerTextFixture))
          expect(prompt.includes(text)).toBe(!fenceWorker);

        const owner = yield* graphs.status({ kind: "user" }, CID, true);
        expect(owner.constellation?.attempts[0]?.claim?.receipts[0]).toMatchObject({
          text: workerTextFixture.receipt,
        });
      })
    );
  }
);

test.each([false, true])(
  "Handover attributes the queued verdict to the Inspector (fenced: %s)",
  async (fenced) => {
    const w = world(":memory:", { onRun: (turn) => completeSummary(turn).pipe(Effect.orDie) });
    await w.run(
      Effect.gen(function* () {
        yield* setup(undefined, "codex", [
          new TaskDefinition({ id: A, title: A, brief: "Build A", kind: "task", inspect: {} }),
        ]);
        const store = yield* EventStore;
        const graphs = yield* Constellations;
        const fields = { constellationId: CID, attemptId: draft().id };
        yield* graphs.command(
          { kind: "session", sessionId: WORKER },
          cid(),
          C.WorkerClaim.make({ ...fields, claim: report() })
        );

        const inspection = (yield* store.model).constellations.get(CID)!.graph.attempts[0]!
          .inspection!;

        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionCreated.make({ session: session(inspection.sessionId) }),
            ]),
        });
        yield* graphs.command(
          { kind: "session", sessionId: inspection.sessionId },
          cid(),
          C.Inspect.make({
            ...fields,
            inspectionId: inspection.id,
            verdict: "approve",
            reason: "Sample verdict description",
          })
        );
        const privacy = store.memoryPrivacy;
        privacy.bindShares(Effect.succeed([]));

        if (fenced) yield* privacy.serialize(privacy.recordExposure(inspection.sessionId));
        yield* runHeader();
        const prompt = w.prompts[1]!;
        expect(prompt).toContain("A: review.");
        expect(prompt).toContain("Claim head");
        expect(prompt.includes("Sample verdict description")).toBe(!fenced);
      })
    );
  }
);

test("Handover preserves a fenced Worker's accepted head", async () => {
  const w = world(":memory:", { onRun: (turn) => completeSummary(turn).pipe(Effect.orDie) });
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* seedWorkerText();
      const store = yield* EventStore;
      const graphs = yield* Constellations;
      const privacy = store.memoryPrivacy;
      privacy.bindShares(Effect.succeed([]));
      yield* privacy.serialize(privacy.recordExposure(WORKER));
      const attempt = (yield* store.model).constellations.get(CID)!.graph.attempts[0]!;
      yield* graphs.command(
        { kind: "user" },
        cid(),
        C.Review.make({
          constellationId: CID,
          attemptId: attempt.id,
          revision: attempt.revision,
          action: ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] }),
        })
      );
      yield* runHeader();
      expect(w.prompts[1]).toContain("A · a1: accepted head");
    })
  );
});

test("the incoming Lead header retains the worker's stopped-after-nudge line", async () => {
  const runs = turnRuns();

  const w = world(":memory:", {
    onRun: (turn) => runs.onRun(turn).pipe(Effect.andThen(completeSummary(turn)), Effect.orDie),
  });

  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* send(WORKER);
      const store = yield* EventStore;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* finish(WORKER);
      const turn = yield* runs.next;
      expect(turn.sessionId).toBe(WORKER);
      const model = yield* store.model;
      const nudged = model.constellations.get(CID)!.graph.attempts[0]!.nudgedAt!;

      const stopped = yield* committedEvent(
        (event) =>
          DomainEvent.guards.NotificationQueued(event) &&
          Predicate.isTagged(event.notification.item, "Stopped") &&
          event.notification.item.attemptId === draft().id
      );

      yield* TestClock.setTime(Date.parse(nudged) + 1);
      yield* signal(WORKER, {
        type: "harness.turnEnded",
        turnId: turn.id,
        status: "completed",
        at: new Date(Date.parse(nudged) + 1).toISOString(),
        checkpoint: null,
        error: null,
      });
      yield* stopped;
      yield* (yield* Constellations).command({ kind: "user" }, cid(), handover());
      const summary = yield* runs.next;
      const header = yield* runs.next;
      expect(summary.sessionId).toBe(LEAD);
      expect(header.sessionId).not.toBe(LEAD);
      expect(header.prompt).toContain("Stopped without claiming · nudged once");
    })
  );
});

test("Lead self-call queues without blocking; boundary runs one summary, then atomically archives and switches", async () => {
  const runs = turnRuns();

  const w = world(":memory:", {
    onRun: (turn) => runs.onRun(turn).pipe(Effect.andThen(completeSummary(turn)), Effect.orDie),
  });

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
      const summary = yield* runs.next;
      const header = yield* runs.next;
      expect(summary.id).toBe(TurnId.make(`${before.handoverRequest!.requestId}:summary`));
      expect(header.id).toBe(TurnId.make(`${before.handoverRequest!.requestId}:header`));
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
      expect(header.prompt).toContain("Settings:");
      expect(header.prompt).toContain("Existing workers continue");
      expect(w.retired).toEqual([LEAD]);
    })
  );
});

const observeSwitch = (store: EventStore["Service"]) => {
  let events: ReadonlyArray<DomainEvent> = [];

  const commit: EventStore["Service"]["commit"] = (options) =>
    store.commit(options).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          if (
            CommitResult.$is("Committed")(result) &&
            result.envelopes.some(({ event }) => ConstellationEvent.guards.LeadChanged(event))
          )
            events = result.envelopes.map(({ event }) => event);
        })
      )
    );

  return { store: { ...store, commit }, events: () => events };
};

test("handover fences the retiring Lead's live Polaris Subagent in the Lead switch commit", async () => {
  const w = world(":memory:", { onRun: (turn) => completeSummary(turn).pipe(Effect.orDie) });
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* send(LEAD);
      const store = yield* EventStore;
      const parentTurnId = (yield* store.model).sessions.get(LEAD)!.turns[0]!.id;
      const childId = SessionId.make("retiring-lead-child");

      const child = patchSession(session(childId), {
        subagent: { parentSessionId: LEAD, parentTurnId, name: "watch", background: true },
      });

      yield* store.commit({
        commandId: null,
        decide: () => Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: child })]),
      });
      yield* send(childId, "Work across the handover");
      yield* finish(LEAD);

      const switched = observeSwitch(store);
      const incoming = yield* runHeader().pipe(Effect.provideService(EventStore, switched.store));
      const switchEvents = switched.events();

      const archived = switchEvents
        .filter(DomainEvent.guards.SessionStateChanged)
        .find((e) => e.sessionId === LEAD);

      expect(archived?.state).toBe("archived");

      const fence = switchEvents.find((event) =>
        Predicate.isTagged(event, "SessionChildStopChanged")
      );

      expect(fence).toMatchObject({ sessionId: childId, pending: true });
      const model = yield* store.model;
      expect(model.sessions.get(childId)?.turns.at(-1)?.status).toBe("working");
      expect(w.retired).toEqual([LEAD]);
      expect(w.turns.at(-1)?.sessionId).toBe(incoming);
      expect(incoming).not.toBe(LEAD);
    })
  );
});

test("Hand over now interrupts the old Turn; a failed summary still supplies all in-transit messages", async () => {
  const runs = turnRuns();

  const w = world(":memory:", {
    canSteer: false,
    onRun: (turn) =>
      runs
        .onRun(turn)
        .pipe(
          Effect.andThen(
            turn.prompt.startsWith("Write a compact handover")
              ? finish(turn.sessionId, "failed").pipe(Effect.orDie)
              : Effect.void
          )
        ),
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
      const oldTurn = (yield* store.model).sessions.get(LEAD)!.turns.at(-1)!;

      const interrupted = yield* committedEvent(
        (event) =>
          DomainEvent.guards.TurnEnded(event) &&
          event.turn.id === oldTurn.id &&
          event.turn.status === "interrupted"
      );

      yield* (yield* ConstellationDelivery).start();
      yield* graphs.command({ kind: "user" }, cid(), handover("", true));
      yield* interrupted;
      expect((yield* runs.next).sessionId).toBe(LEAD);
      const header = yield* runs.next;
      expect(header.sessionId).not.toBe(LEAD);

      const inTransit = header.prompt
        .split("Every message in transit:\n")[1]
        ?.split("\nSettings:")[0];

      expect(inTransit).toContain("Keep this pending");
      expect(header.prompt).toContain("could not provide a summary");
      expect((yield* store.model).constellations.get(CID)!.messages.size).toBe(1);
    })
  );
});

test("a superseded request cannot change the Lead; only the latest summary is used", async () => {
  const runs = turnRuns();
  const release = Deferred.makeUnsafe<void>();

  const w = world(":memory:", {
    onRun: (turn) =>
      runs
        .onRun(turn)
        .pipe(
          Effect.andThen(turn.prompt.includes("Old focus") ? Deferred.await(release) : Effect.void),
          Effect.andThen(
            completeSummary(
              turn,
              turn.prompt.includes("Old focus")
                ? "Old generated summary."
                : "Latest generated summary."
            )
          ),
          Effect.orDie
        ),
  });

  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const graphs = yield* Constellations;

      const run = (requestId: string) =>
        performHandover(CID, requestId).pipe(Effect.provideService(ConstellationOwner, HOST));

      yield* graphs.command({ kind: "user" }, cid(), handover("Old focus"));
      const old = (yield* store.model).constellations.get(CID)!.handoverRequest!.requestId;
      const running = yield* run(old).pipe(Effect.forkChild);
      expect((yield* runs.next).id).toBe(TurnId.make(`${old}:summary`));

      yield* graphs.command({ kind: "user" }, cid(), handover("Latest focus"));
      const latest = (yield* store.model).constellations.get(CID)!.handoverRequest!.requestId;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(running);
      const before = (yield* store.model).constellations.get(CID)!;
      expect(before.graph.leadSessionId).toBe(LEAD);
      expect(before.handoverRequest?.requestId).toBe(latest);

      yield* run(latest);
      expect((yield* runs.next).prompt).toContain("Latest focus");
      const header = yield* runs.next;
      expect(header.id).toBe(TurnId.make(`${latest}:header`));
      expect(header.prompt).toContain("Latest generated summary.");
      expect(header.prompt).not.toContain("Old generated summary.");
      const after = (yield* store.model).constellations.get(CID)!;
      expect(after.graph.leadSessionId).toBe(header.sessionId);
      expect(after.handovers).toHaveLength(1);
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
              ctx({ attempts: [draft(G, id, sessionId)], now: AT })
            );

            return decision.rejection === null
              ? Effect.succeed(decision.events)
              : Effect.fail(decision.rejection);
          },
        });

      yield* dispatch(LEAD, "gate-1");
      yield* send(LEAD);
      yield* graphs.command({ kind: "session", sessionId: LEAD }, cid(), handover());
      const request = (yield* store.model).constellations.get(CID)!.handoverRequest!;
      const switched = observeSwitch(store);
      yield* performHandover(CID, request.requestId).pipe(
        Effect.provideService(EventStore, switched.store),
        Effect.provideService(ConstellationOwner, HOST)
      );
      const graph = (yield* store.model).constellations.get(CID)!;
      expect(graph.graph.attempts.find((a) => a.id === "gate-1")!.state).toBe("lost");
      expect(graph.graph.attempts[0]!.sessionId).toBe(WORKER);
      expect(graph.graph.attempts[0]!.state).toBe("working");
      expect(w.turns.at(-1)!.prompt).toContain("Gate G was in progress at handover: re-run it");

      const batch = switched.events();

      const stop = batch.findIndex(
        (event) =>
          ConstellationEvent.guards.AttemptSettled(event) &&
          event.attemptId === AttemptId.make("gate-1")
      );

      expect(stop).toBeGreaterThanOrEqual(0);
      expect(stop).toBeLessThan(batch.findIndex(ConstellationEvent.guards.LeadChanged));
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
  const runs = turnRuns();

  const w = world(":memory:", {
    onRun: (turn) => runs.onRun(turn).pipe(Effect.andThen(completeSummary(turn)), Effect.orDie),
  });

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
      const request = (yield* store.model).constellations.get(CID)!.handoverRequest!;
      expect(request.from).toBe(LEAD);
      yield* finish(LEAD);
      expect((yield* runs.next).id).toBe(TurnId.make(`${request.requestId}:summary`));
      const header = yield* runs.next;
      expect(header.id).toBe(TurnId.make(`${request.requestId}:header`));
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

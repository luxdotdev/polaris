import { expect, test } from "bun:test";
import {
  CommandId,
  type DomainEvent,
  AnswerAction,
  ConstellationQuestion,
  HostId,
  MessageTarget,
  PlanOperation,
  RemoteWorkerAssignment,
  ReviewAction,
  WorkerPlacement,
  Attempt,
} from "@polaris/protocol";
import { Deferred, Effect, Predicate, Struct } from "effect";
import {
  A,
  B,
  C,
  CID,
  LEAD,
  ctx,
  draft,
  report,
  task,
} from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import {
  ConstellationDelivery,
  ConstellationSessionEffects,
  applyWorkerDelivery,
} from "../delivery/index.ts";
import { pendingInputs } from "../delivery/messages.ts";
import {
  finish,
  send,
  setup,
  STANDALONE,
  wait,
  WORKER,
  world,
  fakeWorkerAdmission,
} from "../delivery/testing.ts";
import { validateRemoteDelivery } from "./remoteDelivery.ts";
import { recordRemoteBlockTrace } from "./remoteBlocked.trace.testing.ts";

const acceptFeed = Effect.fnUntraced(function* () {
  const store = yield* EventStore;
  const feed = draft(B, "feed", STANDALONE);
  const claim = report(feed.branch, "feed-head");

  const commands = [
    {
      command: C.Dispatch.make({
        constellationId: CID,
        tasks: [
          { taskId: B, worker: WorkerPlacement.cases.Existing.make({ sessionId: STANDALONE }) },
        ],
      }),
      context: ctx({ attempts: [feed] }),
    },
    {
      command: C.WorkerClaim.make({ constellationId: CID, attemptId: feed.id, claim }),
      context: ctx({
        binding: { kind: "session", sessionId: STANDALONE },
        claimProbe: { branch: feed.branch, head: claim.head, dirtyPaths: [] },
      }),
    },
    {
      command: C.Review.make({
        constellationId: CID,
        attemptId: feed.id,
        revision: 1,
        action: ReviewAction.cases.Accept.make({ mergedHead: claim.head, receipts: [] }),
      }),
      context: ctx(),
    },
  ];

  for (const { command, context } of commands)
    yield* store.commit({
      commandId: CommandId.make(crypto.randomUUID()),
      decide: (model) => {
        const result = decideConstellation(model.constellations.get(CID), command, context);
        expect(result.rejection).toBeNull();

        return Effect.succeed(result.events);
      },
    });
});

const askBase = C.WorkerAsk.make({
  constellationId: CID,
  attemptId: draft().id,
  question: new ConstellationQuestion({
    id: "base",
    to: "lead",
    text: "Which base?",
    blocking: true,
  }),
});

const answerBase = C.Answer.make({
  constellationId: CID,
  action: AnswerAction.cases.Question.make({
    attemptId: draft().id,
    questionId: "base",
    text: "Use integration",
  }),
});

test.each(["accepted dependency", "answer before block", "amendment"] as const)(
  "remote worker's boundary resumes it once: %s",
  async (scenario) => {
    const answersBlock = scenario === "answer before block";
    const amendment = scenario === "amendment";
    const worker = world();
    await worker.run(
      Effect.gen(function* () {
        yield* setup();
        yield* fakeWorkerAdmission(yield* EventStore, WORKER);
        yield* send(WORKER);
        const workerContext = yield* Effect.context<EventStore | ConstellationSessionEffects>();
        const arrived = yield* Deferred.make<void>();
        const settled = yield* Deferred.make<void>();
        const remoteId = HostId.make("remote-worker");
        let checks = 0;
        let ownerStore: EventStore["Service"] | undefined;

        const owner = world(":memory:", {
          attempt: new Attempt(Struct.assign(draft(), { hostId: remoteId })),
          remoteSend: (packet) =>
            Effect.gen(function* () {
              const store = ownerStore;

              if (store === undefined) throw new Error("owner not ready");
              yield* applyWorkerDelivery(packet, (p, model) =>
                Effect.gen(function* () {
                  checks++;
                  const graph = (yield* store.model).constellations.get(CID)!.graph;
                  yield* validateRemoteDelivery(p, model, [
                    new RemoteWorkerAssignment({
                      graph,
                      attemptId: p.attemptId,
                      repoPath: "/tmp/fake-remote",
                    }),
                  ]);
                  yield* Deferred.succeed(arrived, undefined);
                })
              ).pipe(Effect.provide(workerContext));
              yield* Deferred.succeed(settled, undefined);
            }).pipe(Effect.orDie),
        });

        yield* Effect.promise(() =>
          owner.run(
            Effect.gen(function* () {
              yield* setup();
              const graphs = yield* Constellations;
              const store = yield* EventStore;
              ownerStore = store;
              const delivery = yield* ConstellationDelivery;
              yield* graphs.command(
                { kind: "user" },
                CommandId.make("add-feed"),
                C.Plan.make({
                  constellationId: CID,
                  operations: [PlanOperation.cases.Add.make({ task: task(B) })],
                })
              );
              yield* delivery.start();

              if (answersBlock) {
                yield* graphs.command(
                  { kind: "session", sessionId: WORKER },
                  CommandId.make("ask"),
                  askBase
                );
                yield* graphs.command(
                  { kind: "session", sessionId: LEAD },
                  CommandId.make("answer"),
                  answerBase
                );
                yield* Deferred.await(arrived);
              }

              if (amendment)
                yield* graphs.command(
                  { kind: "session", sessionId: LEAD },
                  CommandId.make("amend"),
                  C.Message.make({
                    constellationId: CID,
                    target: MessageTarget.cases.Worker.make({ attemptId: draft().id }),
                    text: "Record the stable cursor",
                    amend: true,
                  })
                );
              else
                yield* graphs.command(
                  { kind: "session", sessionId: WORKER },
                  CommandId.make("block"),
                  C.WorkerBlock.make({
                    constellationId: CID,
                    attemptId: draft().id,
                    on: answersBlock ? [] : [B],
                    reason: answersBlock ? "Waiting for Lead answer" : "Waiting for feed",
                  })
                );

              if (scenario === "accepted dependency") yield* acceptFeed();
              yield* Deferred.await(arrived);
              const before = (yield* store.model).sequence;

              const input = pendingInputs((yield* store.model).constellations.get(CID)!).find(
                (i) => i.sessionId === WORKER
              )!;

              expect(worker.turns).toHaveLength(0);
              expect(worker.steers).toHaveLength(0);
              expect((yield* store.model).constellations.get(CID)!.graph.attempts[0]!.state).toBe(
                amendment ? "working" : "blocked"
              );
              yield* finish(WORKER).pipe(Effect.provide(workerContext));
              yield* Deferred.await(settled);
              yield* wait(() =>
                Effect.map(
                  store.model,
                  (m) => m.constellations.get(CID)!.inputDeliveries.size === 1
                )
              );
              expect(checks).toBeGreaterThanOrEqual(2);
              expect(worker.turns).toHaveLength(1);

              const expected = {
                "accepted dependency": "B accepted at feed-head",
                "answer before block": "Use integration",
                amendment: "Record the stable cursor",
              };

              expect(worker.turns[0]!.prompt).toContain(expected[scenario]);
              expect(worker.steers).toHaveLength(0);

              const events = yield* store.readConstellationEvents({
                constellationId: CID,
                after: before,
                upTo: (yield* store.model).sequence,
              });

              const tags: DomainEvent["_tag"][] = amendment
                ? ["WorkerInputDelivered"]
                : ["AttemptUnblocked", "WorkerInputDelivered"];

              if (answersBlock || amendment) tags.push("OperatorMessageResolved");
              expect(events.map((e) => e.event._tag)).toEqual(tags);
              expect(
                events.filter((e) => Predicate.isTagged(e.event, "AttemptUnblocked"))
              ).toHaveLength(amendment ? 0 : 1);
              yield* delivery.acknowledge(JSON.stringify([input.id, WORKER]), WORKER);
              yield* delivery.flush();
              expect(worker.turns).toHaveLength(1);
              expect(
                (yield* store.model).constellations
                  .get(CID)!
                  .graph.attempts.find((a) => a.taskId === A)!.blockedOn
              ).toEqual([]);
              const remoteStore = yield* EventStore.pipe(Effect.provide(workerContext));

              if (scenario === "accepted dependency")
                yield* recordRemoteBlockTrace(store, remoteStore, remoteId);
            })
          )
        );
      })
    );
  }
);

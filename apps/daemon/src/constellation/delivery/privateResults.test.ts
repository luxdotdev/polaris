import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AnswerAction,
  AttemptId,
  CommandId,
  Constellation,
  ConstellationEvent,
  ConstellationId,
  ConstellationQuestion,
  DomainEvent,
  MessageTarget,
  PersonId,
  PlanOperation,
  ReviewAction,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  SHARE_ROLE_GRANTS,
} from "@polaris/protocol";
import { Effect } from "effect";
import {
  A,
  AT,
  B,
  C,
  CID,
  HOST,
  LEAD,
  draft,
  report,
  task,
} from "../../engine/constellation.testing.ts";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { graphData } from "../data.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { deliverDigest } from "./digest.ts";
import { deliverLocalInput } from "./local.ts";
import { pendingInputs } from "./messages.ts";
import { finish, send, setup, signal, STANDALONE, WORKER, world } from "./testing.ts";
import { deliverWatch } from "./watchTurn.ts";

const PREVIOUS = ConstellationId.make("also-shared");

const ATTEMPT = AttemptId.make("a1");

const worker = { kind: "session", sessionId: WORKER } as const;

const user = { kind: "user" } as const;

const privateQuestion = "Question text for review";

const privateProgress = "Progress note for review";

const privateMessage = "Peer message for review";

const claim = report(undefined, undefined, "Claim summary for review");

const commandId = () => CommandId.make(crypto.randomUUID());

const share = (target: ShareTarget) =>
  new Share({
    id: ShareId.make("existing-share"),
    target,
    issuer: "https://example.com",
    person: new SharePerson({
      id: PersonId.make("guest"),
      login: "guest",
      name: "Guest",
      avatarUrl: null,
      commitEmail: null,
    }),
    role: "commenter",
    grant: SHARE_ROLE_GRANTS.commenter,
    createdAt: AT,
    expiresAt: "2099-01-01T00:00:00.000Z",
    revokedAt: null,
  });

const direct = (sessionId: typeof LEAD) => ShareTarget.cases.Session.make({ sessionId });

const effective = ShareTarget.cases.Constellation.make({ constellationId: PREVIOUS });

const fenceWorker = Effect.fnUntraced(function* () {
  const { memoryPrivacy } = yield* EventStore;
  memoryPrivacy.bindShares(Effect.succeed([]));
  yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(WORKER));
});

const publishFixture = Effect.fnUntraced(function* (target: ShareTarget) {
  const store = yield* EventStore;
  const privacy = store.memoryPrivacy;

  return yield* privacy.serialize(
    Effect.gen(function* () {
      if (!privacy.allowsTarget(yield* store.model, target)) return false;
      privacy.bindShares(Effect.succeed([share(target)]));

      return true;
    })
  );
});

const results = Effect.fnUntraced(function* (to: "lead" | "user") {
  const graphs = yield* Constellations;
  yield* graphs.command(
    worker,
    commandId(),
    C.WorkerProgress.make({
      constellationId: CID,
      attemptId: ATTEMPT,
      note: privateProgress,
    })
  );
  yield* graphs.command(
    worker,
    commandId(),
    C.WorkerClaim.make({
      constellationId: CID,
      attemptId: ATTEMPT,
      claim,
    })
  );
  yield* graphs.command(
    worker,
    commandId(),
    C.WorkerAsk.make({
      constellationId: CID,
      attemptId: ATTEMPT,
      question: new ConstellationQuestion({ id: "q1", text: privateQuestion, to, blocking: true }),
    })
  );
});

const otherGraph = Effect.fnUntraced(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        ConstellationEvent.cases.ConstellationStarted.make({
          constellationId: PREVIOUS,
          revision: 1,
          constellation: new Constellation({
            ...graphData(model.constellations.get(CID)!.graph),
            id: PREVIOUS,
            revision: 1,
            tasks: [],
            attempts: [],
          }),
        }),
      ]),
  });
});

const acceptAsUser = Effect.fnUntraced(function* () {
  const graphs = yield* Constellations;
  const owner = yield* graphs.status(user, CID, true);
  const attempt = owner.constellation!.attempts.find((a) => a.id === ATTEMPT)!;
  expect(attempt.claim?.summary).toBe(claim.summary);

  const accepted = yield* graphs.command(
    user,
    commandId(),
    C.Review.make({
      constellationId: CID,
      attemptId: ATTEMPT,
      revision: attempt.revision,
      action: ReviewAction.cases.Accept.make({ mergedHead: claim.head, receipts: [] }),
    })
  );

  expect(accepted.constellation?.attempts[0]?.state).toBe("accepted");
});

test.each([
  { route: "turn", coverage: "direct" },
  { route: "steer", coverage: "effective" },
  { route: "turn", coverage: "private" },
  { route: "steer", coverage: "private" },
])(
  "Lead $route preserves Claim state and orders Worker prose against $coverage Share coverage",
  async ({ route, coverage }) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* setup();
        yield* fenceWorker();

        if (coverage === "effective") yield* otherGraph();

        if (coverage !== "private")
          expect(yield* publishFixture(coverage === "effective" ? effective : direct(LEAD))).toBe(
            true
          );

        if (route === "steer") {
          yield* send(LEAD);
          yield* signal(LEAD, { type: "harness.opened" });
        }

        // A Lead question waits for a Turn boundary; a steer carries the user's.
        yield* results(route === "steer" ? "user" : "lead");
        expect(
          yield* deliverDigest(CID).pipe(Effect.provideService(ConstellationOwner, HOST))
        ).toBe(true);
        const body = (route === "steer" ? w.steers[0] : w.prompts[0])!;
        expect(body).toContain("A: review.");
        expect(body.includes(privateQuestion)).toBe(coverage === "private");
        const store = yield* EventStore;
        expect(store.memoryPrivacy.exposed(LEAD)).toBe(coverage === "private");

        if (coverage === "private") expect(yield* publishFixture(direct(LEAD))).toBe(false);
        yield* acceptAsUser();
      })
    );
  }
);

const attachNavigator = Effect.fnUntraced(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        DomainEvent.cases.NavigatorAttached.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          sessionId: STANDALONE,
        }),
      ]),
  });
});

const peerMessage = Effect.fnUntraced(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        ConstellationEvent.cases.PeerMessage.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          from: ATTEMPT,
          to: ATTEMPT,
          text: privateMessage,
        }),
      ]),
  });
});

test.each([
  { route: "turn", shared: true },
  { route: "steer", shared: true },
  { route: "turn", shared: false },
  { route: "steer", shared: false },
])(
  "Navigator $route keeps Worker results private (recipient shared: $shared)",
  async ({ route, shared }) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* setup();
        yield* attachNavigator();
        yield* fenceWorker();

        if (shared) expect(yield* publishFixture(direct(STANDALONE))).toBe(true);

        if (route === "steer") {
          yield* send(STANDALONE);
          yield* signal(STANDALONE, { type: "harness.opened" });
        }

        yield* peerMessage();
        yield* results("user");
        // No Lead Turn is copied: the source of all private prose is the Worker.
        expect(
          yield* deliverWatch(CID, undefined).pipe(Effect.provideService(ConstellationOwner, HOST))
        ).not.toBeNull();
        const body = (route === "steer" ? w.steers[0] : w.prompts[0])!;
        expect(body).toContain("In review: A");

        for (const text of [claim.summary, privateProgress, privateQuestion, privateMessage])
          expect(body.includes(text)).toBe(!shared);
        const store = yield* EventStore;
        expect(store.memoryPrivacy.exposed(STANDALONE)).toBe(!shared);

        if (!shared) expect(yield* publishFixture(direct(STANDALONE))).toBe(false);

        if (route === "turn") yield* finish(STANDALONE);
        expect(
          yield* deliverWatch(CID, undefined).pipe(Effect.provideService(ConstellationOwner, HOST))
        ).toBeNull();
      })
    );
  }
);

test("a Claim-only Lead digest leaves the recipient shareable", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* fenceWorker();
      yield* (yield* Constellations).command(
        worker,
        commandId(),
        C.WorkerClaim.make({
          constellationId: CID,
          attemptId: ATTEMPT,
          claim,
        })
      );
      yield* deliverDigest(CID).pipe(Effect.provideService(ConstellationOwner, HOST));
      expect(w.prompts[0]).toContain("A: review.");
      expect(w.prompts[0]).not.toContain(claim.summary);
      expect(yield* publishFixture(direct(LEAD))).toBe(true);
    })
  );
});

test.each([
  { recipient: LEAD, shared: true },
  { recipient: LEAD, shared: false },
  { recipient: STANDALONE, shared: true },
  { recipient: STANDALONE, shared: false },
])(
  "a local peer message to $recipient respects Share ordering (shared: $shared)",
  async ({ recipient, shared }) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* setup(undefined, undefined, [task(A), task(B)]);
        yield* fenceWorker();
        const store = yield* EventStore;
        const target = draft(B, "peer-attempt", recipient);
        yield* store.commit({
          commandId: null,
          decide: (model) =>
            Effect.succeed([
              ConstellationEvent.cases.AttemptStarted.make({
                constellationId: CID,
                revision: model.constellations.get(CID)!.graph.revision + 1,
                attempt: target,
              }),
            ]),
        });

        if (shared) expect(yield* publishFixture(direct(recipient))).toBe(true);
        yield* (yield* Constellations).command(
          worker,
          commandId(),
          C.WorkerMessage.make({
            constellationId: CID,
            attemptId: ATTEMPT,
            to: B,
            text: privateMessage,
          })
        );

        const input = pendingInputs((yield* store.model).constellations.get(CID)!).find(
          (i) => i.sessionId === recipient
        )!;

        yield* deliverLocalInput(CID, input).pipe(Effect.provideService(ConstellationOwner, HOST));
        expect(w.prompts[0]?.includes(privateMessage)).toBe(!shared);
        expect(store.memoryPrivacy.exposed(recipient)).toBe(!shared);
        expect(pendingInputs((yield* store.model).constellations.get(CID)!)).toHaveLength(0);
      })
    );
  }
);

test("a private Lead Turn starts behind a durable fence that survives reopening", async () => {
  const db = join(tempDir("polaris-private-result-"), "host.sqlite");

  const w = world(db, {
    onRun: (turn) =>
      Effect.gen(function* () {
        expect(turn.prompt).toContain(privateQuestion);
        expect((yield* EventStore).memoryPrivacy.exposed(turn.sessionId)).toBe(true);
      }),
  });

  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* fenceWorker();
      yield* results("lead");
      expect(yield* deliverDigest(CID).pipe(Effect.provideService(ConstellationOwner, HOST))).toBe(
        true
      );
    })
  );
  await world(db).run(
    Effect.gen(function* () {
      const store = yield* EventStore;
      expect(yield* publishFixture(direct(LEAD))).toBe(false);
      expect((yield* store.model).sessions.get(LEAD)?.turns.at(-1)?.prompt).toContain(
        privateQuestion
      );
    })
  );
});

test.each([
  { by: "lead", route: "turn", shared: false },
  { by: "lead", route: "steer", shared: true },
  { by: "navigator", route: "turn", shared: true },
  { by: "navigator", route: "steer", shared: false },
  { by: "user", route: "turn", shared: true },
] as const)(
  "$by operator text on a $route keeps its author (shared: $shared)",
  async ({ by, route, shared }) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* setup();
        yield* attachNavigator();
        const store = yield* EventStore;
        const source = by === "navigator" ? STANDALONE : LEAD;
        store.memoryPrivacy.bindShares(Effect.succeed([]));
        yield* store.memoryPrivacy.serialize(store.memoryPrivacy.recordExposure(source));

        if (shared) expect(yield* publishFixture(direct(WORKER))).toBe(true);

        if (route === "steer") {
          yield* store.commit({
            commandId: CommandId.make(`${ATTEMPT}:start`),
            internalReceipt: "startup",
            decide: () => Effect.succeed([]),
          });
          yield* send(WORKER);
          yield* signal(WORKER, { type: "harness.opened" });
        }

        const body = "Review the fixture's wording.";
        // Events carry the original role; the Navigator can be released before this is drained.
        yield* store.commit({
          commandId: null,
          decide: (model) => {
            const revision = model.constellations.get(CID)!.graph.revision + 1;

            const event = ConstellationEvent.cases.OperatorMessageSent.make({
              constellationId: CID,
              revision,
              id: "review-note",
              authority: "conversation",
              target: MessageTarget.cases.Worker.make({ attemptId: ATTEMPT }),
              text: body,
              by,
              questionId: null,
            });

            return Effect.succeed(
              by === "navigator"
                ? [
                    event,
                    ConstellationEvent.cases.NavigatorReleased.make({
                      constellationId: CID,
                      revision: revision + 1,
                      sessionId: STANDALONE,
                      reason: "completed",
                    }),
                  ]
                : [event]
            );
          },
        });
        const input = pendingInputs((yield* store.model).constellations.get(CID)!)[0]!;
        yield* deliverLocalInput(CID, input).pipe(Effect.provideService(ConstellationOwner, HOST));
        const text = (route === "turn" ? w.prompts : w.steers)[0]!;
        expect(text.includes(body)).toBe(by === "user" || !shared);
        expect(store.memoryPrivacy.exposed(WORKER)).toBe(by !== "user" && !shared);
        expect(pendingInputs((yield* store.model).constellations.get(CID)!)).toHaveLength(0);
      })
    );
  }
);

test("an active Task's updated brief keeps the author of the copied description", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const graphs = yield* Constellations;
      const text = "Check the pagination in the fixture.";

      const edit = (revision: number, patch: { title?: string; brief?: string }) =>
        C.Plan.make({
          constellationId: CID,
          operations: [PlanOperation.cases.Edit.make({ taskId: A, revision, task: patch })],
        });

      const revision = (yield* store.model).constellations.get(CID)!.graph.tasks[0]!.revision;
      yield* graphs.command(
        { kind: "session", sessionId: LEAD },
        commandId(),
        edit(revision, { title: text })
      );
      yield* graphs.command(user, commandId(), edit(revision + 1, { brief: text }));
      store.memoryPrivacy.bindShares(Effect.succeed([]));
      yield* store.memoryPrivacy.serialize(store.memoryPrivacy.recordExposure(LEAD));
      expect(yield* publishFixture(direct(WORKER))).toBe(true);
      const input = pendingInputs((yield* store.model).constellations.get(CID)!)[0]!;
      yield* deliverLocalInput(CID, input).pipe(Effect.provideService(ConstellationOwner, HOST));
      expect(w.prompts).toHaveLength(1);
      expect(w.prompts[0]).not.toContain(text);
      expect(store.memoryPrivacy.exposed(WORKER)).toBe(false);
      const page = yield* graphs.logbook.read(user, { constellationId: CID, taskId: A });
      expect(page.entries.at(-1)?.text).toBe(text);
    })
  );
});

test.each([false, true])(
  "a queued Navigator answer keeps its author in a Lead digest (shared: %s)",
  async (shared) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* setup();
        yield* attachNavigator();
        const store = yield* EventStore;
        const graphs = yield* Constellations;
        yield* graphs.command(
          worker,
          commandId(),
          C.WorkerAsk.make({
            constellationId: CID,
            attemptId: ATTEMPT,
            question: new ConstellationQuestion({
              id: "q1",
              text: "Which file?",
              to: "user",
              blocking: false,
            }),
          })
        );
        const text = "Use the example notes.";
        yield* graphs.command(
          { kind: "session", sessionId: STANDALONE },
          commandId(),
          C.Answer.make({
            constellationId: CID,
            action: AnswerAction.cases.Question.make({
              attemptId: ATTEMPT,
              questionId: "q1",
              text,
            }),
          })
        );
        store.memoryPrivacy.bindShares(Effect.succeed([]));
        yield* store.memoryPrivacy.serialize(store.memoryPrivacy.recordExposure(STANDALONE));

        if (shared) expect(yield* publishFixture(direct(LEAD))).toBe(true);
        expect(
          yield* deliverDigest(CID).pipe(Effect.provideService(ConstellationOwner, HOST))
        ).toBe(true);
        expect(w.prompts[0]?.includes(text)).toBe(!shared);
        expect(store.memoryPrivacy.exposed(LEAD)).toBe(!shared);
      })
    );
  }
);

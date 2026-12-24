/**
 * A `SendFeedback` that waits, behind a paused queue (ENG-941) or a Turn in flight (ENG-957):
 * the Turn it starts as still carries its batch and Comments, so they read as sent with it.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  Command,
  CommentAnchor,
  CommentId,
  FeedbackBatch,
  PersonId,
  SessionId,
  SessionPlacement,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  TurnId,
  TurnTrigger,
} from "@polaris/protocol";
import { Effect, Layer, Predicate } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { ShareBook } from "../shares/identities.ts";
import { commentsOf } from "../store/comments.ts";
import { EventStore } from "../store/EventStore.ts";
import { queueOf } from "../store/queuedTurns.ts";
import { Engine } from "./Engine.ts";
import { QUEUE_LIMIT } from "./session.queue.ts";
import { PairingBook } from "./queueAccess.ts";
import {
  cid,
  engineLayer,
  type FakeDriver,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const S = SessionId.make("s-feedback-queue");

const OWNER = Actor.cases.Client.make({});

const ana = Actor.cases.Teammate.make({
  shareId: ShareId.make("share-Ana"),
  personId: PersonId.make("person-Ana"),
  name: "Ana",
});

const anaShareWith = (grant: Share["grant"]) =>
  new Share({
    id: ShareId.make("share-Ana"),
    target: ShareTarget.cases.Session.make({ sessionId: S }),
    issuer: "https://accounts.example",
    person: new SharePerson({
      id: PersonId.make("person-Ana"),
      login: "ana",
      name: "Ana",
      avatarUrl: null,
      commitEmail: null,
    }),
    role: "contributor",
    grant,
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2999-01-01T00:00:00.000Z",
    revokedAt: null,
  });

const anaShare = anaShareWith(["read", "comment", "approve", "turn"]);

const COMMENT = CommentId.make("c-ana");

test("a SendFeedback queued behind a paused queue starts with its batch, and its Comments read as sent with it", async () => {
  const driver = makeFakeDriver("claude", {
    onInterrupt: (session) => [
      HarnessEvent.TurnEnded({
        turnId: session.turns.at(-1)!.turnId,
        status: "interrupted",
        error: null,
      }),
    ],
  });

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [driver],
  }).pipe(
    Layer.provide(Layer.succeed(ShareBook)({ all: Effect.succeed([anaShare]), bind: () => {} })),
    Layer.provide(Layer.succeed(PairingBook)({ all: Effect.succeed(null), bind: () => {} }))
  );

  const dispatch = (command: Command, actor: Actor = OWNER) =>
    Effect.flatMap(Engine, (engine) =>
      engine.dispatch({ commandId: cid("fb"), command, deviceLabel: "MacBook", actor })
    );

  const record = Effect.map(
    Effect.flatMap(EventStore, (store) => store.model),
    (model) => model.sessions.get(S)!
  );

  const batch = new FeedbackBatch({ message: "Tighten the parser", comments: [] });

  await Effect.runPromise(
    Effect.gen(function* () {
      const repo = fakeRepo();
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
      const model = yield* waitFor((m) => m.workspaces.size > 0);
      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId: S,
          workspaceId: [...model.workspaces.keys()][0]!,
          harness: "claude",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "first",
          attachments: [],
        })
      );
      yield* waitUntil(() => driver.latest(S)?.turns.length === 1);
      const first = (yield* record).turns[0]!;

      // Ana's Turn waits; the Interrupt pauses the queue behind it.
      yield* dispatch(
        Command.cases.SendTurn.make({ sessionId: S, prompt: "from Ana", attachments: [] }),
        ana
      );
      yield* dispatch(Command.cases.Interrupt.make({ sessionId: S }), ana);
      yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

      yield* dispatch(
        Command.cases.AddComment.make({
          sessionId: S,
          commentId: COMMENT,
          anchor: CommentAnchor.cases.DiffLines.make({
            turnId: first.id,
            path: "src/parse.ts",
            side: "new",
            start: 1,
            end: 1,
            code: "const x = 1;",
          }),
          body: "This drops the last token",
        }),
        ana
      );
      yield* dispatch(
        Command.cases.SendFeedback.make({
          sessionId: S,
          feedback: batch,
          attachments: [],
          commentIds: [COMMENT],
        })
      );

      const queued = queueOf(yield* record);
      expect(queued.map((q) => q.actor)).toEqual([ana, OWNER]);
      yield* dispatch(
        Command.cases.CancelQueuedTurn.make({ sessionId: S, turnId: queued[0]!.id }),
        ana
      );
      yield* dispatch(Command.cases.ResumeQueue.make({ sessionId: S }));
      yield* waitUntil(() => driver.latest(S)?.turns.length === 2);

      const after = yield* record;
      const started = after.turns.at(-1)!;

      expect(started).toMatchObject({
        id: queued[1]!.id,
        actor: OWNER,
        feedback: batch,
        commentIds: [COMMENT],
      });
      expect(commentsOf(after).get(COMMENT)).toMatchObject({
        author: ana,
        sentInTurnId: started.id,
      });

      // Sent, it is no longer Ana's to edit.
      const edit = yield* Effect.flip(
        dispatch(
          Command.cases.EditComment.make({ sessionId: S, commentId: COMMENT, body: "later" }),
          ana
        )
      );

      expect(Predicate.isTagged(edit, "CommandRejected") && edit.reason).toBe(
        "the Comment was already sent"
      );
    }).pipe(Effect.provide(layer))
  );
});

const FEEDBACK = new FeedbackBatch({ message: "Tighten the parser", comments: [] });

const dispatch = (command: Command, actor: Actor = OWNER) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid("fb"), command, deviceLabel: "MacBook", actor })
  );

const record = Effect.map(
  Effect.flatMap(EventStore, (store) => store.model),
  (model) => model.sessions.get(S)!
);

const feedback = (commentIds: ReadonlyArray<CommentId> = []) =>
  Command.cases.SendFeedback.make({
    sessionId: S,
    feedback: FEEDBACK,
    attachments: [],
    commentIds,
  });

/** Runs `program` in a session with its first Turn working; nobody shares it without `shares`. */
const whileWorking = (
  driver: FakeDriver,
  program: Effect.Effect<void, unknown, Engine | EventStore>,
  shares: ReadonlyArray<Share> = []
) =>
  Effect.gen(function* () {
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
    const model = yield* waitFor((m) => m.workspaces.size > 0);
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId: S,
        workspaceId: [...model.workspaces.keys()][0]!,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "first",
        attachments: [],
      })
    );
    yield* waitUntil(() => driver.latest(S)?.turns.length === 1);
    yield* program;
  }).pipe(
    Effect.provide(
      engineLayer({
        filename: join(tempDir(), "state.sqlite"),
        fakes: makeFakes(),
        drivers: [driver],
      }).pipe(
        Layer.provide(Layer.succeed(ShareBook)({ all: Effect.succeed(shares), bind: () => {} })),
        Layer.provide(Layer.succeed(PairingBook)({ all: Effect.succeed(null), bind: () => {} }))
      )
    ),
    Effect.runPromise
  );

const complete = (driver: FakeDriver, turnId: TurnId) =>
  driver.latest(S)!.emit(HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }));

const rejection = (command: Command) =>
  Effect.map(Effect.flip(dispatch(command)), (error) =>
    Predicate.isTagged(error, "CommandRejected") ? error.reason : error._tag
  );

describe("a SendFeedback sent while a Turn is in flight (ENG-957)", () => {
  test("queues in a session nobody shares, and starts with its batch when the Turn completes", async () => {
    const driver = makeFakeDriver("claude");

    await whileWorking(
      driver,
      Effect.gen(function* () {
        const first = (yield* record).turns[0]!;
        yield* dispatch(
          Command.cases.AddComment.make({
            sessionId: S,
            commentId: COMMENT,
            anchor: CommentAnchor.cases.DiffLines.make({
              turnId: first.id,
              path: "src/parse.ts",
              side: "new",
              start: 1,
              end: 1,
              code: "const x = 1;",
            }),
            body: "This drops the last token",
          })
        );
        yield* dispatch(feedback([COMMENT]));

        const waiting = queueOf(yield* record);
        expect(waiting.map((q) => [q.feedback, q.commentIds])).toEqual([[FEEDBACK, [COMMENT]]]);
        expect(driver.latest(S)!.turns).toHaveLength(1);

        // Its prompt already quotes the Comment, so the Comment is neither edited nor sent again.
        expect(
          yield* rejection(
            Command.cases.EditComment.make({ sessionId: S, commentId: COMMENT, body: "later" })
          )
        ).toBe("the Comment is in a queued Turn; cancel that Turn to change it");
        expect(yield* rejection(feedback([COMMENT]))).toBe(
          `Comment ${COMMENT} is already in a queued Turn`
        );

        complete(driver, first.id);
        yield* waitUntil(() => driver.latest(S)?.turns.length === 2);

        const after = yield* record;
        expect(after.turns.at(-1)).toMatchObject({
          id: waiting[0]!.id,
          feedback: FEEDBACK,
          commentIds: [COMMENT],
        });
        expect(queueOf(after)).toEqual([]);
        expect(commentsOf(after).get(COMMENT)?.sentInTurnId).toBe(waiting[0]!.id);
      })
    );
  });

  test("a cancelled one frees its Comments to be edited and sent", async () => {
    const driver = makeFakeDriver("claude");

    await whileWorking(
      driver,
      Effect.gen(function* () {
        const first = (yield* record).turns[0]!;
        yield* dispatch(
          Command.cases.AddComment.make({
            sessionId: S,
            commentId: COMMENT,
            anchor: CommentAnchor.cases.MessageText.make({
              turnId: first.id,
              messageId: "m1",
              start: 0,
              end: 2,
              quote: "ok",
            }),
            body: "Why?",
          })
        );
        yield* dispatch(feedback([COMMENT]));
        yield* dispatch(
          Command.cases.CancelQueuedTurn.make({
            sessionId: S,
            turnId: queueOf(yield* record)[0]!.id,
          })
        );
        yield* dispatch(
          Command.cases.EditComment.make({ sessionId: S, commentId: COMMENT, body: "Why this?" })
        );
        yield* dispatch(feedback([COMMENT]));

        const waiting = queueOf(yield* record);
        expect(waiting).toHaveLength(1);
        expect(waiting[0]!.prompt).toContain("Why this?");
      })
    );
  });

  test("queues behind a Turn the Harness started, instead of being dropped", async () => {
    const driver = makeFakeDriver("claude", { steer: true });

    await whileWorking(
      driver,
      Effect.gen(function* () {
        complete(driver, (yield* record).turns[0]!.id);
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        const auto = TurnId.make("auto");
        driver.latest(S)!.emit(
          HarnessEvent.TurnStarted({
            turnId: auto,
            prompt: "",
            trigger: TurnTrigger.cases.BackgroundTasksReported.make({
              tasks: [{ id: "cmd", kind: "command" }],
            }),
          })
        );
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "working");
        yield* dispatch(feedback());
        expect(queueOf(yield* record).map((q) => q.feedback)).toEqual([FEEDBACK]);

        complete(driver, auto);
        yield* waitUntil(() => driver.latest(S)?.turns.length === 2);
        expect((yield* record).turns.at(-1)?.feedback).toEqual(FEEDBACK);
      })
    );
  });

  test("a full queue refuses it", async () => {
    await whileWorking(
      makeFakeDriver("claude"),
      Effect.gen(function* () {
        yield* Effect.replicateEffect(dispatch(feedback()), QUEUE_LIMIT);
        expect(yield* rejection(feedback())).toBe(
          `the queue is full (${QUEUE_LIMIT} Turns); wait for one to start`
        );
      })
    );
  });

  test.each([
    ["holds", true],
    ["lacks", false],
  ] as const)("a Teammate whose Share %s approve queues it as such", async (_, approves) => {
    const share = approves ? anaShare : anaShareWith(["read", "comment", "turn"]);

    await whileWorking(
      makeFakeDriver("claude"),
      Effect.gen(function* () {
        yield* dispatch(feedback(), ana);
        yield* dispatch(feedback());
        expect(queueOf(yield* record).map((q) => [q.actor, q.approves])).toEqual([
          [ana, approves],
          [OWNER, true],
        ]);
      }),
      [share]
    );
  });
});

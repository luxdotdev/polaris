/**
 * A Share's role change reaches what its person already had under way (ENG-960): the Engine
 * decides on the Shares as they stand inside the commit, not as they stood at the gate.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  ApprovalDecision,
  Command,
  CommentAnchor,
  CommentId,
  DomainEvent,
  FeedbackBatch,
  type Grant,
  PersonId,
  RequestId,
  SessionId,
  SessionPlacement,
  Share,
  SHARE_ROLE_GRANTS,
  ShareId,
  SharePerson,
  type ShareRole,
  ShareTarget,
} from "@polaris/protocol";
import { Effect, Layer, Predicate } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { ShareBook } from "../shares/identities.ts";
import { EventStore } from "../store/EventStore.ts";
import { queueOf } from "../store/queuedTurns.ts";
import { Engine } from "./Engine.ts";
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

const S = SessionId.make("s-role");

const REQUEST = RequestId.make("req-role");

const person = new SharePerson({
  id: PersonId.make("person-ana"),
  login: "ana",
  name: "Ana",
  avatarUrl: null,
  commitEmail: null,
});

const share = (
  role: ShareRole,
  revokedAt: string | null = null,
  grant: Grant = SHARE_ROLE_GRANTS[role]
) =>
  new Share({
    id: ShareId.make("share-ana"),
    target: ShareTarget.cases.Session.make({ sessionId: S }),
    issuer: "https://accounts.example",
    person,
    role,
    grant,
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2999-01-01T00:00:00.000Z",
    revokedAt,
  });

const ana = Actor.cases.Teammate.make({
  shareId: ShareId.make("share-ana"),
  personId: person.id,
  name: person.name,
});

const setup = () => {
  let current = share("contributor");
  let onPairingsRead = () => {};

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
    Layer.provide(Layer.succeed(ShareBook)({ all: Effect.sync(() => [current]), bind: () => {} })),
    Layer.provide(
      Layer.succeed(PairingBook)({
        all: Effect.sync(() => {
          onPairingsRead();

          return null;
        }),
        bind: () => {},
      })
    )
  );

  const become = (next: Share) => {
    current = next;
  };

  return {
    driver,
    layer,
    become,
    /** The role changes while the Engine prepares its next look at the queue, before it commits. */
    demoteBeforeCommit: () => {
      onPairingsRead = () => become(share("commenter"));
    },
  };
};

/** `command` as the gate let it through while Ana was a Contributor. */
const asContributor = (command: Command) => {
  const grant: Grant = SHARE_ROLE_GRANTS.contributor;

  return Effect.flatMap(Engine, (engine) =>
    engine.dispatch({
      commandId: cid("role"),
      command,
      deviceLabel: "Laptop",
      actor: ana,
      extensionGrant: grant,
      shareRole: "contributor",
    })
  );
};

const asOwner = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid("role"), command, deviceLabel: "MacBook" })
  );

const sendTurn = (prompt: string) =>
  Command.cases.SendTurn.make({ sessionId: S, prompt, attachments: [] });

const sendFeedback = (message: string) =>
  Command.cases.SendFeedback.make({
    sessionId: S,
    feedback: new FeedbackBatch({ message, comments: [] }),
    attachments: [],
  });

const working = (driver: FakeDriver) =>
  Effect.gen(function* () {
    yield* asOwner(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
    const model = yield* waitFor((m) => m.workspaces.size > 0);
    yield* asOwner(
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
    yield* waitFor((m) => m.sessions.get(S)?.session.state === "working");
  });

const endTurn = (driver: FakeDriver) =>
  Effect.sync(() => {
    const harness = driver.latest(S)!;
    harness.emit(
      HarnessEvent.TurnEnded({
        turnId: harness.turns.at(-1)!.turnId,
        status: "completed",
        error: null,
      })
    );
  });

/** The queue is empty: its Turn was cancelled, or handed to the Harness. */
const drained = Effect.gen(function* () {
  yield* waitFor((m) => {
    const record = m.sessions.get(S);

    return record !== undefined && queueOf(record).length === 0;
  });
  const { sequence } = yield* Effect.flatMap(EventStore, (store) => store.model);
  const store = yield* EventStore;
  const log = yield* store.readEvents({ after: 0, upTo: sequence, sessionId: S });

  return log.flatMap(({ event }) =>
    DomainEvent.guards.QueuedTurnCancelled(event) ? [event.reason] : []
  );
});

const queued = Effect.map(
  Effect.flatMap(EventStore, (store) => store.model),
  (model) => queueOf(model.sessions.get(S)!)
);

const prompts = (driver: FakeDriver) => driver.latest(S)!.turns.map((turn) => turn.prompt);

const run = <A, E>(
  layer: Layer.Layer<Engine | EventStore>,
  program: Effect.Effect<A, E, Engine | EventStore>
) => Effect.runPromise(program.pipe(Effect.provide(layer)));

describe("a Contributor moved to Commenter", () => {
  test.each([
    ["a Turn", sendTurn("queued as a contributor")],
    ["feedback", sendFeedback("queued as a contributor")],
  ])(
    "can't run %s already queued, even when the role changes as the Turn before it ends",
    async (_, command) => {
      const { driver, layer, demoteBeforeCommit } = setup();

      await run(
        layer,
        Effect.gen(function* () {
          yield* working(driver);
          yield* asContributor(command);
          expect(yield* queued).toHaveLength(1);
          demoteBeforeCommit();
          yield* endTurn(driver);

          expect(yield* drained).toEqual(["Their share no longer allows turns"]);
          expect(prompts(driver)).toEqual(["first"]);
        })
      );
    }
  );

  test("can't run a paused Turn when the role changes as the owner resumes the queue", async () => {
    const { driver, layer, demoteBeforeCommit } = setup();

    await run(
      layer,
      Effect.gen(function* () {
        yield* working(driver);
        yield* asContributor(sendTurn("queued as a contributor"));
        yield* asOwner(Command.cases.Interrupt.make({ sessionId: S }));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        demoteBeforeCommit();
        yield* asOwner(Command.cases.ResumeQueue.make({ sessionId: S }));

        expect(yield* drained).toEqual(["Their share no longer allows turns"]);
        expect(prompts(driver)).toEqual(["first"]);
      })
    );
  });

  test.each([
    ["an open approval", share("commenter"), "allow", "approve"],
    ["a Turn", share("commenter"), "send", "turn"],
    ["a new Model", share("commenter"), "model", null],
    ["feedback", share("commenter"), "feedback", "turn"],
    ["a Turn, once revoked", share("contributor", "2026-06-01T00:00:00.000Z"), "send", null],
  ] as const)(
    "is refused %s the gate let through on the old role",
    async (_, next, what, needed) => {
      const { driver, layer, become } = setup();

      const commands = {
        allow: Command.cases.RespondToApproval.make({
          sessionId: S,
          requestId: REQUEST,
          decision: ApprovalDecision.cases.Allow.make({ remember: false }),
        }),
        send: sendTurn("too late"),
        feedback: sendFeedback("too late"),
        model: Command.cases.SetModel.make({ sessionId: S, model: "opus", effort: null }),
      };

      await run(
        layer,
        Effect.gen(function* () {
          yield* working(driver);
          const harness = driver.latest(S)!;
          harness.emit(
            HarnessEvent.ApprovalRequested({
              turnId: harness.turns.at(-1)!.turnId,
              requestId: REQUEST,
              kind: "command",
              title: "Run bun test",
              detail: null,
              options: [],
            })
          );
          yield* waitFor((m) => m.sessions.get(S)?.session.state === "needs-you");
          become(next);

          const refusal = yield* Effect.flip(asContributor(commands[what]));

          expect(Predicate.isTagged(refusal, "NotGranted")).toBe(true);
          expect(refusal).toMatchObject({ needed });

          // Nothing of it was recorded: the request is still the owner's to answer.
          const model = yield* Effect.flatMap(EventStore, (store) => store.model);
          expect(model.sessions.get(S)?.session.state).toBe("needs-you");
          expect(queueOf(model.sessions.get(S)!)).toEqual([]);
        })
      );
    }
  );

  test("still comments, and no longer resolves what others wrote", async () => {
    const { driver, layer, become } = setup();

    await run(
      layer,
      Effect.gen(function* () {
        yield* working(driver);

        const [turn] = (yield* Effect.flatMap(EventStore, (store) => store.model)).sessions.get(
          S
        )!.turns;

        const comment = (id: string) =>
          Command.cases.AddComment.make({
            sessionId: S,
            commentId: CommentId.make(id),
            anchor: CommentAnchor.cases.DiffLines.make({
              turnId: turn!.id,
              path: "src/parse.ts",
              side: "new",
              start: 1,
              end: 1,
              code: "const x = 1;",
            }),
            body: "Why?",
          });

        yield* asOwner(comment("owners"));
        become(share("commenter"));
        yield* asContributor(comment("anas"));

        const resolve = Command.cases.ResolveComment.make({
          sessionId: S,
          commentId: CommentId.make("owners"),
        });

        expect(yield* Effect.flip(asContributor(resolve))).toMatchObject({
          reason: "only its author, the session's owner or a Contributor resolves a Comment",
        });
      })
    );
  });
});

test.each([
  ["a Turn", sendTurn("sent as approve goes")],
  ["feedback", sendFeedback("sent as approve goes")],
])("%s queues without approve when the Share lost it since the gate", async (_, command) => {
  const { driver, layer, become } = setup();
  const withoutApprove = SHARE_ROLE_GRANTS.contributor.filter((kind) => kind !== "approve");

  await run(
    layer,
    Effect.gen(function* () {
      yield* working(driver);
      yield* asContributor(command);
      become(share("contributor", null, withoutApprove));
      yield* asContributor(command);

      expect((yield* queued).map(({ approves }) => approves)).toEqual([true, false]);
    })
  );
});

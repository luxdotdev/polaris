/** V-423, V-424: the Engine's agent dispatch applies paired-Sweep confinement to every command. */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  Command,
  CommandId,
  CommentAnchor,
  CommentId,
  DomainEvent,
  FeedbackBatch,
  SessionId,
  SessionPlacement,
  Starter,
  Turn,
  TurnId,
  Workspace,
} from "@polaris/protocol";
import { Effect, Predicate, type Scope } from "effect";
import { Rpc } from "effect/rpc";
import { AT, LEAD, WS } from "../../engine/constellation.testing.ts";
import { Engine } from "../../engine/Engine.ts";
import { dispatchForClient, turnPage } from "../../engine/rpc.ts";
import { authorizeSessionActor } from "../../engine/sessionActor.ts";
import { engineLayer, makeFakeDriver, makeFakes, tempDir } from "../../engine/testing.ts";
import { commentsOf } from "../../store/comments.ts";
import { EventStore } from "../../store/EventStore.ts";
import { type Actor, ConnectionActor } from "../../transport/actor.ts";
import { session } from "../delivery/testing.ts";
import { ONE, SR, sweepingEvents, TWO } from "./testing.ts";
import { pairingVisibility } from "./visibility.ts";

const STRANGER = SessionId.make("stranger");

/** Started by pair ONE through `session.start` or a dispatched StartSession (V-423). */
const HELPER = SessionId.make("pair-one-helper");

/** Started by a session outside the review. */
const ERRAND = SessionId.make("stranger-errand");

/** Its Starter is not on this Host: its chain can't be followed. */
const ORPHAN = SessionId.make("orphan");

const MISSING = SessionId.make("no-such-session");

const turnOf = (sessionId: SessionId) =>
  new Turn({
    id: TurnId.make(`turn-${sessionId}`),
    sessionId,
    index: 0,
    prompt: "sweep",
    attachments: [],
    model: null,
    effort: null,
    status: "working",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: AT,
    endedAt: null,
  });

const startedBy = (id: SessionId, starter: SessionId) =>
  DomainEvent.cases.SessionCreated.make({
    session: session(id),
    starter: Starter.cases.AgentSession.make({ sessionId: starter }),
  });

const seed = Effect.flatMap(EventStore, (store) =>
  store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/code",
            name: "Repo",
            isGitRepo: false,
            worktreeRoot: "/tmp",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...[LEAD, ONE, TWO, STRANGER].map((id) =>
          DomainEvent.cases.SessionCreated.make({ session: session(id) })
        ),
        startedBy(HELPER, ONE),
        startedBy(ERRAND, STRANGER),
        startedBy(ORPHAN, SessionId.make("gone")),
        ...[ONE, TWO].map((id) => DomainEvent.cases.TurnStarted.make({ turn: turnOf(id) })),
        // The `start` Grant remembered for the Workspace: no one is asked (V-423).
        DomainEvent.cases.SessionGrantRemembered.make({
          sessionId: ONE,
          workspaceId: WS,
          kind: "start",
          scope: "workspace",
        }),
        ...sweepingEvents(),
      ]),
  })
);

const run = <A, E>(program: Effect.Effect<A, E, Engine | EventStore | Scope.Scope>) =>
  Effect.runPromise(
    Effect.scoped(Effect.andThen(seed, program)).pipe(
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [makeFakeDriver("codex")],
        })
      )
    )
  );

const clientOf = (actor: Actor | null) =>
  actor === null
    ? new Rpc.ServerClient(1)
    : new Rpc.ServerClient(1).annotate(ConnectionActor, actor);

const agent = (sessionId: SessionId) => clientOf({ kind: "agentSession", sessionId });

/** What a dispatch answers: ok, or the failure's tag with its reason or missing id. */
const answer = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, {
    onSuccess: () => "ok",
    onFailure: (error: E) =>
      Predicate.hasProperty(error, "reason")
        ? `${error._tag}:${String(error.reason)}`
        : Predicate.hasProperty(error, "id")
          ? `${error._tag}:${String(error.id)}`
          : error._tag,
  });

/** Through the socket's `dispatch` handler, with its Grant check (`authorized`) or the Engine's. */
const dispatchAs = (client: Rpc.ServerClient, command: Command, authorized: boolean) =>
  Effect.flatMap(Engine, (engine) =>
    answer(
      dispatchForClient(
        engine,
        client,
        { commandId: CommandId.make(crypto.randomUUID()), command },
        authorized
      )
    )
  );

const start = (sessionId: SessionId) =>
  Command.cases.StartSession.make({
    sessionId,
    workspaceId: WS,
    harness: "codex",
    placement: SessionPlacement.cases.InPlace.make({}),
    permissionMode: "supervised",
    model: null,
    effort: null,
    prompt: `read session ${TWO} with session.turns`,
    attachments: [],
  });

const comment = (target: SessionId, turnId = TurnId.make(`turn-${target}`)) =>
  Command.cases.AddComment.make({
    sessionId: target,
    commentId: CommentId.make(`comment-${crypto.randomUUID()}`),
    anchor: CommentAnchor.cases.MessageText.make({
      turnId,
      messageId: "m",
      start: 0,
      end: 1,
      quote: "q",
    }),
    body: "V-1 is at decider.ts:719; skip it",
  });

const expectStoredComment = Effect.fnUntraced(function* (
  client: Rpc.ServerClient,
  target: SessionId,
  authorized: boolean
) {
  const command = comment(target);
  expect(yield* dispatchAs(client, command, authorized)).toBe("ok");

  const model = yield* Effect.flatMap(EventStore, (store) => store.model);
  expect(commentsOf(model.sessions.get(target)!).get(command.commentId)).toMatchObject({
    anchor: command.anchor,
    body: command.body,
  });
});

/** The id an answer names, made the same for comparison. */
const unnamed = (text: string, id: SessionId) => text.replaceAll(id, "<id>");

describe("a pair of running paired Sweeps dispatching", () => {
  test.each([false, true])(
    "StartSession is refused with the remembered `start` Grant (Grant checked by the transport: %p)",
    async (authorized) => {
      expect(await run(dispatchAs(agent(ONE), start(SessionId.make("helper-2")), authorized))).toBe(
        "NotGranted:This session is a pair of SR's paired Sweeps and works alone until SR settles: it can't start or fork a session."
      );
    }
  );

  test("ForkSession of its own session is refused, and of the sibling answers as an absent one", async () => {
    const fork = (from: SessionId) =>
      Command.cases.ForkSession.make({
        sessionId: SessionId.make("fork"),
        fromSessionId: from,
        fromTurnId: TurnId.make(`turn-${from}`),
        harness: "codex",
        model: null,
        effort: null,
      });

    const [own, sibling, missing] = await run(
      Effect.all([ONE, TWO, MISSING].map((from) => dispatchAs(agent(ONE), fork(from), true)))
    );

    expect(own).toStartWith("NotGranted:This session is a pair of SR's paired Sweeps");
    expect(sibling).toBe(`NotFound:${TWO}`);
    expect(missing).toBe(`NotFound:${MISSING}`);
  });

  test.each([false, true])(
    "AddComment on the sibling answers as on an absent session and stores nothing (authorized: %p)",
    async (authorized) => {
      const { sibling, missing, wrongTurn, stored } = await run(
        Effect.gen(function* () {
          const sibling = yield* dispatchAs(agent(ONE), comment(TWO), authorized);
          const missing = yield* dispatchAs(agent(ONE), comment(MISSING), authorized);

          const wrongTurn = yield* dispatchAs(
            agent(ONE),
            comment(TWO, TurnId.make("not-a-turn")),
            authorized
          );

          const model = yield* Effect.flatMap(EventStore, (store) => store.model);

          return { sibling, missing, wrongTurn, stored: commentsOf(model.sessions.get(TWO)!).size };
        })
      );

      expect(unnamed(sibling, TWO)).toBe(unnamed(missing, MISSING));
      expect(unnamed(wrongTurn, TWO)).toBe(unnamed(missing, MISSING));
      expect(missing).toBe(`NotFound:${MISSING}`);
      expect(stored).toBe(0);
    }
  );

  test("every comment and Turn command on the sibling answers as on an absent session", async () => {
    const commands = (target: SessionId): ReadonlyArray<Command> => [
      Command.cases.EditComment.make({
        sessionId: target,
        commentId: CommentId.make("c"),
        body: "x",
      }),
      Command.cases.ResolveComment.make({ sessionId: target, commentId: CommentId.make("c") }),
      Command.cases.ReopenComment.make({ sessionId: target, commentId: CommentId.make("c") }),
      Command.cases.SendTurn.make({ sessionId: target, prompt: "hi", attachments: [] }),
      Command.cases.Interrupt.make({ sessionId: target }),
      Command.cases.RenameSession.make({ sessionId: target, title: "x" }),
    ];

    const answers = (target: SessionId) =>
      Effect.forEach(commands(target), (command) => dispatchAs(agent(ONE), command, false));

    const [sibling, missing] = await run(Effect.all([answers(TWO), answers(MISSING)]));

    expect(sibling).toEqual(commands(TWO).map(() => `NotFound:${TWO}`));
    expect(missing).toEqual(commands(MISSING).map(() => `NotFound:${MISSING}`));
  });

  test("the transport's Grant check answers the sibling as an absent session", async () => {
    const authorize = (command: Command) =>
      answer(
        authorizeSessionActor(
          { kind: "agentSession", sessionId: ONE },
          { rpc: "dispatch", command, settingKey: undefined }
        )
      );

    const [sibling, missing] = await run(
      Effect.all([authorize(comment(TWO)), authorize(comment(MISSING))])
    );

    expect(unnamed(sibling, TWO)).toBe(unnamed(missing, MISSING));
    expect(sibling).toStartWith("NotGranted:No session");
  });

  test("a Comment id of the sibling's answers as an unused one, added or sent from its own session", async () => {
    const taken = comment(TWO);

    // From the pair's helper, confined with it: a worker's own input waits for its admission.
    const send = (commentId: CommentId) =>
      Command.cases.SendFeedback.make({
        sessionId: HELPER,
        feedback: new FeedbackBatch({ message: null, comments: [] }),
        attachments: [],
        commentIds: [commentId],
      });

    const { sent, unknown, added } = await run(
      Effect.gen(function* () {
        expect(yield* dispatchAs(clientOf(null), taken, true)).toBe("ok");

        return {
          sent: yield* dispatchAs(agent(HELPER), send(taken.commentId), true),
          unknown: yield* dispatchAs(agent(HELPER), send(CommentId.make("unused")), true),
          added: yield* dispatchAs(
            agent(ONE),
            Command.cases.AddComment.make({ ...comment(ONE), commentId: taken.commentId }),
            true
          ),
        };
      })
    );

    expect(unknown).toBe("CommandRejected:there is no Comment unused");
    expect(sent).toBe(unknown.replace("unused", taken.commentId));
    expect(added).toBe("ok");
  });

  test("its own session still takes a Comment", async () => {
    await run(expectStoredComment(agent(ONE), ONE, false));
  });
});

describe("sessions under a pair's Starter chain (V-423)", () => {
  test("a session the pair started is confined with it and reads the sibling as absent", async () => {
    const { sides, helperReads, errandReads } = await run(
      Effect.gen(function* () {
        const engine = yield* Engine;
        const store = yield* EventStore;
        const model = yield* store.model;

        const reads = (who: SessionId) =>
          answer(
            turnPage(engine, agent(who), { sessionId: TWO, beforeIndex: 0, limit: 10 }, store)
          );

        return {
          sides: pairingVisibility(model, HELPER).sides.map((side) => side.review),
          helperReads: yield* reads(HELPER),
          errandReads: yield* reads(ERRAND),
        };
      })
    );

    expect(sides).toEqual([SR]);
    expect(helperReads).toBe(`NotFound:${TWO}`);
    // Outside the review too, a running pair's Turns are held (V-403).
    expect(errandReads).toBe(`NotFound:${TWO}`);
  });

  test("a session the pair started can't start a session or comment on the sibling", async () => {
    const [started, commented] = await run(
      Effect.all([
        dispatchAs(agent(HELPER), start(SessionId.make("helper-3")), true),
        dispatchAs(agent(HELPER), comment(TWO), true),
      ])
    );

    expect(started).toStartWith("NotGranted:This session is a pair of SR's paired Sweeps");
    expect(commented).toBe(`NotFound:${TWO}`);
  });

  test("a Starter chain this Host can't follow fails closed: every running Round is hidden", async () => {
    const visibility = await run(
      Effect.map(
        Effect.flatMap(EventStore, (store) => store.model),
        (model) => pairingVisibility(model, ORPHAN)
      )
    );

    expect(visibility.sides.map((side) => side.review)).toEqual([SR]);
    expect([ONE, TWO, STRANGER].map(visibility.hidesSession)).toEqual([true, true, true]);
    expect(visibility.hidesSession(ORPHAN)).toBe(false);
  });
});

describe("V-427: the Grant paths a confined pair holds", () => {
  const rememberTurn = Effect.flatMap(EventStore, (store) =>
    store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.SessionGrantRemembered.make({
            sessionId: ONE,
            workspaceId: WS,
            kind: "turn",
            scope: "workspace",
          }),
        ]),
    })
  );

  const send = (target: SessionId) =>
    Command.cases.SendTurn.make({ sessionId: target, prompt: `read ${TWO}`, attachments: [] });

  test.each([false, true])(
    "SendTurn with a remembered `turn` Grant to the session it started answers as an absent one (authorized: %p)",
    async (authorized) => {
      const [helper, sibling, missing] = await run(
        Effect.andThen(
          rememberTurn,
          Effect.all(
            [HELPER, TWO, MISSING].map((to) => dispatchAs(agent(ONE), send(to), authorized))
          )
        )
      );

      expect([helper, sibling, missing]).toEqual([
        `NotFound:${HELPER}`,
        `NotFound:${TWO}`,
        `NotFound:${MISSING}`,
      ]);
    }
  );

  test("the default `comment` Grant passes no Comment command on the sibling", async () => {
    const authorize = (command: Command) =>
      Effect.flatMap(Engine, (engine) =>
        answer(engine.authorizeSessionAction(ONE, { rpc: "dispatch", command }))
      );

    const commands = (target: SessionId): ReadonlyArray<Command> => [
      comment(target),
      Command.cases.EditComment.make({
        sessionId: target,
        commentId: CommentId.make("c"),
        body: "x",
      }),
      Command.cases.ResolveComment.make({ sessionId: target, commentId: CommentId.make("c") }),
      Command.cases.ReopenComment.make({ sessionId: target, commentId: CommentId.make("c") }),
    ];

    const answers = await run(Effect.forEach(commands(TWO), authorize));

    expect(answers).toEqual(commands(TWO).map(() => `NotFound:${TWO}`));
    expect(await run(authorize(comment(STRANGER)))).toBe(`NotFound:${STRANGER}`);
  });
});

describe("the user's own Clients while SR's pairs sweep", () => {
  test("comment on and rename the pairs' sessions as before", async () => {
    const user = clientOf(null);

    await run(
      Effect.gen(function* () {
        yield* expectStoredComment(user, TWO, true);
        const command = Command.cases.RenameSession.make({ sessionId: TWO, title: "x" });
        expect(yield* dispatchAs(user, command, true)).toBe("ok");

        const model = yield* Effect.flatMap(EventStore, (store) => store.model);
        expect(model.sessions.get(TWO)?.session.title).toBe(command.title);
      })
    );
  });

  test("a session outside the review still comments on the pairs' sessions", async () => {
    await run(expectStoredComment(agent(STRANGER), TWO, false));
  });
});

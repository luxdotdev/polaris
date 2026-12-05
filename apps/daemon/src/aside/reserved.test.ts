import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  Command,
  CommandRejected,
  DomainEvent,
  QueuedTurn,
  SessionId,
  SessionPlacement,
  TurnId,
} from "@polaris/protocol";
import { Effect, Predicate, Stream } from "effect";
import { Engine } from "../engine/Engine.ts";
import { cid, completesTurns, makeFakeDriver, tempDir, waitUntil } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { sessionId, workspace } from "../suggestedReply/testing.ts";
import { ASIDE_NOT_A_TURN, isAsideCommand } from "./reserved.ts";
import { commitAll, run, scripted, seed } from "./testing.ts";

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const QUESTION = "/btw why did the parser fail?";

const reserved: ReadonlyArray<readonly [string, Command]> = [
  ["a Turn", Command.cases.SendTurn.make({ sessionId, prompt: QUESTION, attachments: [] })],
  [
    "a Turn with leading space",
    Command.cases.SendTurn.make({ sessionId, prompt: `\n ${QUESTION}`, attachments: [] }),
  ],
  [
    "an upper-case /BTW",
    Command.cases.SendTurn.make({ sessionId, prompt: "/BTW why?", attachments: [] }),
  ],
  [
    "a mixed-case /Btw on its own line",
    Command.cases.SendTurn.make({ sessionId, prompt: "/Btw\nwhy?", attachments: [] }),
  ],
  ["a bare /btw", Command.cases.SendTurn.make({ sessionId, prompt: "/btw", attachments: [] })],
  ["a Steer", Command.cases.Steer.make({ sessionId, text: QUESTION })],
  [
    "a queued Turn's edit",
    Command.cases.EditQueuedTurn.make({
      sessionId,
      turnId: TurnId.make("t-queued"),
      prompt: QUESTION,
    }),
  ],
  [
    "a new session's first prompt",
    Command.cases.StartSession.make({
      sessionId: SessionId.make("s-new"),
      workspaceId: workspace.id,
      harness: "codex",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "auto-edits",
      model: null,
      effort: null,
      prompt: QUESTION,
      attachments: [],
    }),
  ],
];

test.each(reserved)(
  "%s that starts with /btw is refused, commits nothing and opens no Harness",
  async (_, command) => {
    const driver = makeFakeDriver("codex");

    await run(
      { runner: scripted().runner, filename: join(tempDir(), "state.sqlite"), driver },
      Effect.gen(function* () {
        yield* seed();
        const store = yield* EventStore;
        const before = (yield* store.model).sequence;

        const refused = yield* Effect.flip(dispatch(command));

        expect(refused).toBeInstanceOf(CommandRejected);
        expect(refused).toMatchObject({ reason: ASIDE_NOT_A_TURN });
        expect((yield* store.model).sequence).toBe(before);
        expect(driver.sessions).toHaveLength(0);
      })
    );
  }
);

test("a prompt that only mentions /btw, or names another command, is still a Turn", async () => {
  const driver = makeFakeDriver("codex");

  expect(
    ["/btwx now", "/BTWX now", "see /btw", "/bt", "btw, fix it"].filter(isAsideCommand)
  ).toEqual([]);

  await run(
    { runner: scripted().runner, filename: join(tempDir(), "state.sqlite"), driver },
    Effect.gen(function* () {
      yield* seed();
      yield* dispatch(
        Command.cases.SendTurn.make({ sessionId, prompt: "see /btw in the docs", attachments: [] })
      );
      yield* waitUntil(() => driver.sessions.some((s) => s.turns.length === 1));
      expect(driver.sessions.flatMap((s) => s.turns.map((t) => t.prompt))).toEqual([
        "see /btw in the docs",
      ]);
    })
  );
});

const queued = (id: string, prompt: string) =>
  DomainEvent.cases.TurnQueued.make({
    turn: new QueuedTurn({
      id: TurnId.make(id),
      sessionId,
      prompt,
      attachments: [],
      actor: Actor.cases.Client.make({}),
      queuedAt: "2026-01-01T00:00:00.000Z",
      editedAt: null,
      approves: true,
      feedback: null,
    }),
  });

test("a /btw already in a persisted queue is dropped with the refusal when the queue advances, and never reaches the Harness", async () => {
  const driver = makeFakeDriver("codex", { onTurn: completesTurns() });
  const filename = join(tempDir(), "state.sqlite");

  // A queue written before the Daemon refused these, as an older Daemon left it on disk.
  await run(
    { runner: scripted().runner, filename, driver: makeFakeDriver("codex") },
    Effect.gen(function* () {
      yield* seed();
      yield* commitAll([
        queued("t-lower", "/btw why did it fail?"),
        queued("t-real", "Run the tests"),
        queued("t-upper", "/BTW and now?"),
        queued("t-last", "Then commit"),
      ]);
    })
  );

  const seen = await run(
    { runner: scripted().runner, filename, driver },
    Effect.scoped(
      Effect.gen(function* () {
        const engine = yield* Engine;
        const events: Array<DomainEvent> = [];
        let live = false;

        yield* engine
          .subscribeSession({
            sessionId,
            afterSequence: null,
            turnLimit: null,
            capabilities: ["session.queued-turns"],
          })
          .pipe(
            Stream.runForEach((item) =>
              Effect.sync(() => {
                if (Predicate.isTagged(item, "Synchronized")) live = true;

                if (Predicate.isTagged(item, "Event")) events.push(item.envelope.event);
              })
            ),
            Effect.forkScoped
          );
        yield* waitUntil(() => live);
        yield* dispatch(Command.cases.ResumeQueue.make({ sessionId }));
        // The first real Turn starts on the resume, the second on its own when that one ends.
        yield* waitUntil(() => driver.sessions.flatMap((s) => s.turns).length === 2);
        yield* waitUntil(
          () => events.filter((e) => Predicate.isTagged(e, "QueuedTurnCancelled")).length === 2
        );

        return events;
      })
    )
  );

  expect(driver.sessions.flatMap((s) => s.turns.map((t) => t.prompt))).toEqual([
    "Run the tests",
    "Then commit",
  ]);
  expect(
    seen.flatMap((e) =>
      Predicate.isTagged(e, "QueuedTurnCancelled") ? [[e.turnId, e.actor, e.reason]] : []
    )
  ).toEqual([
    [TurnId.make("t-lower"), null, ASIDE_NOT_A_TURN],
    [TurnId.make("t-upper"), null, ASIDE_NOT_A_TURN],
  ]);
});

import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, CommandRejected, SessionId, SessionPlacement, TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import { Engine } from "../engine/Engine.ts";
import { cid, makeFakeDriver, tempDir, waitUntil } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { sessionId, workspace } from "../suggestedReply/testing.ts";
import { ASIDE_NOT_A_TURN, isAsideCommand } from "./reserved.ts";
import { run, scripted, seed } from "./testing.ts";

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

  expect(["/btwx now", "see /btw", "/bt", "btw, fix it"].filter(isAsideCommand)).toEqual([]);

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

/** `session.turns`: older Turns a page at a time, for a Client that opened on the latest few. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  DomainEvent,
  encodeJsonFrame,
  NotFound,
  SessionId,
  SessionStreamItem,
  TurnItem,
  TurnPage,
  Workspace,
} from "@polaris/protocol";
import { Effect, Exit, Option, Predicate, Schema, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { patchSession, patchTurn } from "../store/patch.ts";
import { Engine } from "./Engine.ts";
import { AT, newSession, newTurn } from "./session.testing.ts";
import { engineLayer, makeFakeDriver, makeFakes, tempDir } from "./testing.ts";

const sessionId = SessionId.make("s-paging");

const pageCap = 50;

const withTurns = (turns: number, pad = "") =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const session = patchSession(newSession("claude", "idle"), { id: sessionId, cwd: tempDir() });
    yield* store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: session.workspaceId,
              path: session.cwd,
              name: "pages",
              isGitRepo: false,
              worktreeRoot: `${session.cwd}.worktrees`,
              hidden: false,
              registeredAt: AT,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({ session, starter: session.starter }),
          ...Array.from({ length: turns }, (_, i) => {
            const turn = patchTurn(newTurn(`p${i}`, i), { sessionId, prompt: `turn ${i}${pad}` });

            return [
              DomainEvent.cases.TurnStarted.make({ turn }),
              DomainEvent.cases.TurnItemCompleted.make({
                sessionId,
                turnId: turn.id,
                subagentId: null,
                item: TurnItem.cases.UserMessage.make({ id: `user-${i}`, text: turn.prompt }),
              }),
              DomainEvent.cases.TurnEnded.make({
                turn: patchTurn(turn, { status: "completed", endedAt: AT }),
              }),
            ];
          }).flat(),
        ]),
    });
  });

const layer = () =>
  engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [makeFakeDriver("claude")],
  });

test("pages walk back from the oldest Turn the Client has to the first", async () => {
  const pages = await Effect.runPromise(
    Effect.gen(function* () {
      yield* withTurns(7);
      const engine = yield* Engine;
      const first = yield* engine.readTurnPage({ sessionId, beforeIndex: 4, limit: 3 });
      const last = yield* engine.readTurnPage({ sessionId, beforeIndex: 1, limit: 3 });

      return { first, last };
    }).pipe(Effect.provide(layer()))
  );

  expect(pages.first.turns.map((t) => t.turn.index)).toEqual([1, 2, 3]);
  expect(pages.first.turns.map((t) => t.turn.prompt)).toEqual(["turn 1", "turn 2", "turn 3"]);
  expect(pages.first.hasMore).toBe(true);
  expect(pages.last.turns.map((t) => t.turn.index)).toEqual([0]);
  expect(pages.last.hasMore).toBe(false);
}, 30_000);

test("a page holds at most MAX_TURN_PAGE Turns, however many the Client asks for", async () => {
  const page = await Effect.runPromise(
    Effect.gen(function* () {
      yield* withTurns(pageCap + 1);
      const engine = yield* Engine;

      return yield* engine.readTurnPage({
        sessionId,
        beforeIndex: pageCap + 1,
        limit: 10_000,
      });
    }).pipe(Effect.provide(layer()))
  );

  expect(page.turns).toHaveLength(pageCap);
  expect(page.turns[0]?.turn.index).toBe(1);
  expect(page.turns.at(-1)?.turn.index).toBe(pageCap);
  expect(page.hasMore).toBe(true);
}, 30_000);

const encodeItem = Schema.encodeSync(Schema.toCodecJson(SessionStreamItem));

const encodePage = Schema.encodeSync(Schema.toCodecJson(TurnPage));

// ENG-535: a long session's Snapshot passed the 16 MB frame, and the phone never opened it.
test("a Snapshot and a page past a frame's worth keep the newest Turns that fit", async () => {
  const { snapshot, page } = await Effect.runPromise(
    Effect.gen(function* () {
      // The prompt shows twice in a Turn (its prompt and its first item): about 3 MB each, 21 in all.
      yield* withTurns(7, "x".repeat(1536 * 1024));
      const engine = yield* Engine;

      const first = yield* engine
        .subscribeSession({ sessionId, afterSequence: null, turnLimit: null })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      return {
        snapshot: first,
        page: yield* engine.readTurnPage({ sessionId, beforeIndex: 7, limit: 7 }),
      };
    }).pipe(Effect.provide(layer()))
  );

  if (!Predicate.isTagged(snapshot, "Snapshot")) throw new Error("expected a Snapshot first");
  expect(snapshot.turns.map((t) => t.turn.index)).toEqual([5, 6]);
  expect(() => encodeJsonFrame(JSON.stringify(encodeItem(snapshot)))).not.toThrow();
  expect(page.turns.map((t) => t.turn.index)).toEqual([5, 6]);
  expect(page.hasMore).toBe(true);
  expect(() => encodeJsonFrame(JSON.stringify(encodePage(page)))).not.toThrow();
}, 60_000);

test("an unknown session is NotFound", async () => {
  const missing = await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;

      return yield* Effect.exit(
        engine.readTurnPage({ sessionId: SessionId.make("nope"), beforeIndex: 1, limit: 5 })
      );
    }).pipe(Effect.provide(layer()))
  );

  expect(missing).toEqual(Exit.fail(new NotFound({ what: "session", id: "nope" })));
});

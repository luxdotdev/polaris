import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, DomainEvent, TurnTrigger } from "@polaris/protocol";
import { Deferred, Effect, Fiber, Predicate } from "effect";
import { CONTINUE_PROMPT } from "../engine/decider.ts";
import { makeFakeDriver, makeFakes, tempDir, waitFor, waitUntil } from "../engine/testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { awaitForegroundReports } from "../subagents/delivery/index.ts";
import {
  assistant,
  childEvents,
  dispatch,
  expectReferences,
  finish,
  PARENT,
  projectEnded,
  recordToolResult,
  reportTurn,
  startParent,
  testLayerFor,
} from "../subagents/delivery/reports.testing.ts";

const testLayer = testLayerFor(makeFakes);

// These histories exercise `boundary`/`restart` after `takeForeground` without `confirmForeground`.
test.each(["cancel", "truncated result", "restart"] as const)(
  "a provisional foreground result survives %s without a complete Harness result",
  async (close) => {
    const filename = join(tempDir(), "state.sqlite");
    const before = makeFakeDriver("codex");

    const child = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const parent = yield* startParent(before);
          const parentTurn = parent.turns[0]!;
          const child = childEvents(parent.session, parentTurn, "foreground", false);
          yield* projectEnded([child], () => "Recovered foreground answer");
          const assembled = yield* Deferred.make<string>();

          const call = yield* awaitForegroundReports(PARENT, [
            { sessionId: child.id, name: child.name },
          ]).pipe(
            Effect.tap((text) =>
              Deferred.succeed(assembled, text).pipe(Effect.andThen(Effect.never))
            ),
            Effect.forkScoped
          );

          const text = yield* Deferred.await(assembled);
          expect(text).toContain("Recovered foreground answer");

          if (close === "truncated result")
            yield* recordToolResult(before, parentTurn.id, text.slice(0, -1));

          if (close !== "restart") {
            yield* Fiber.interrupt(call);
            yield* finish(before, PARENT, parentTurn.id, "interrupted");
            const report = yield* reportTurn();
            expectReferences(report, [child]);
            expect(report.prompt).toContain("Recovered foreground answer");
          }

          return child;
        })
      ).pipe(Effect.provide(testLayer([before], filename)))
    );

    if (close !== "restart") return;

    const after = makeFakeDriver("codex");
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* waitFor((m) => m.sessions.get(PARENT)?.session.state === "needs-you");
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId: PARENT, prompt: "return", attachments: [] })
        );
        yield* waitUntil(() => after.latest(PARENT)?.turns.length === 1);
        yield* finish(after, PARENT, after.latest(PARENT)!.turns[0]!.turnId);
        const report = yield* reportTurn(2);
        expectReferences(report, [child]);
        expect(report.prompt).toContain("Recovered foreground answer");
      }).pipe(Effect.provide(testLayer([after], filename)))
    );
  }
);

// Stop the real background delivery fiber just after its journal commit, before the Harness call.
const loseAfterJournal = (store: EventStore["Service"]): EventStore["Service"] => ({
  ...store,
  commit: (options) =>
    store
      .commit(options)
      .pipe(
        Effect.tap((result) =>
          Predicate.isTagged(result, "Committed") &&
          result.envelopes.some(
            ({ event }) =>
              DomainEvent.guards.TurnStarted(event) &&
              TurnTrigger.guards.SubagentsReported(event.turn.trigger)
          )
            ? Effect.never
            : Effect.void
        )
      ),
});

// `deliver; restart; resume` replays; `deliver; confirmBackground; restart; resume` does not.
test.each(["journaled", "confirmed"] as const)(
  "Continue after restart uses the right prompt for a %s background report Turn",
  async (stage) => {
    const filename = join(tempDir(), "state.sqlite");
    const before = makeFakeDriver("codex");

    const saved = await Effect.runPromise(
      Effect.gen(function* () {
        const parent = yield* startParent(before);
        const child = childEvents(parent.session, parent.turns[0]!, "background", true);
        yield* projectEnded([child], () => "Saved background answer");
        yield* finish(before, PARENT, parent.turns[0]!.id);
        const turn = yield* reportTurn();
        expectReferences(turn, [child]);

        if (stage === "journaled") {
          expect(before.latest(PARENT)?.turns.map(({ turnId }) => turnId)).toEqual([
            parent.turns[0]!.id,
          ]);
        } else {
          yield* waitUntil(() => before.latest(PARENT)?.turns.length === 2);
          before
            .latest(PARENT)!
            .emit(
              HarnessEvent.ItemCompleted({ turnId: turn.id, item: assistant("I got the report") })
            );
          const store = yield* EventStore;
          yield* waitFor(
            (m) => m.sessions.get(PARENT)?.turns[1]?.replyPreview === "I got the report"
          );
          expect(yield* store.subagentReports.pending(PARENT)).toEqual([]);
        }

        return turn;
      }).pipe(
        Effect.provide(
          testLayer([before], filename, stage === "journaled" ? loseAfterJournal : undefined)
        )
      )
    );

    const after = makeFakeDriver("codex");
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* waitFor((m) => m.sessions.get(PARENT)?.session.state === "needs-you");
        expect(after.latest(PARENT)).toBeUndefined();
        yield* dispatch(Command.cases.Continue.make({ sessionId: PARENT }));
        yield* waitUntil(() => after.latest(PARENT)?.turns.length === 1);
        expect(after.latest(PARENT)?.turns[0]).toMatchObject({
          turnId: saved.id,
          prompt: stage === "journaled" ? saved.prompt : CONTINUE_PROMPT,
        });
        expect(saved.prompt).toContain("Saved background answer");
        const store = yield* EventStore;
        expect(yield* store.subagentReports.pending(PARENT)).toEqual([]);
      }).pipe(Effect.provide(testLayer([after], filename)))
    );
  }
);

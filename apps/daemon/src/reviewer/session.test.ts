import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Command, ReviewerChoice, ReviewSubject, SessionId } from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { Engine } from "../engine/Engine.ts";
import {
  cid,
  fakeRepo,
  engineLayer,
  makeFakeDriver,
  makeFakes,
  tempDir,
} from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { ReviewerPolicyLive } from "./index.ts";
import { recoverReviewer } from "./recovery.ts";
import { startReviewerSession, TURN_TIMEOUT } from "./session.ts";
import { ReviewerSessions } from "./sessions.ts";

const dirs: Array<string> = [];

const subject = ReviewSubject.cases.SessionTurns.make({
  sessionId: SessionId.make("ses_reviewed"),
  firstTurnId: null,
  lastTurnId: null,
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});

test("an unfinished Reviewer times out, interrupts its Turn, and retains its no-prompt identity after restart", async () => {
  const dir = tempDir();
  const repo = fakeRepo();
  dirs.push(dir, repo);
  const turnStarted = Deferred.makeUnsafe<void>();
  const interrupted = Deferred.makeUnsafe<void>();

  const driver = makeFakeDriver("codex", {
    onTurn: () => {
      Deferred.doneUnsafe(turnStarted, Effect.void);

      return [];
    },
    onInterrupt: () => {
      Deferred.doneUnsafe(interrupted, Effect.void);

      return [];
    },
  });

  const filename = join(dir, "state.sqlite");

  const engine = engineLayer({ filename, fakes: makeFakes(), drivers: [driver] }).pipe(
    Layer.provide(ReviewerPolicyLive),
    Layer.provideMerge(ReviewerSessions.layer)
  );

  const reviewerId = await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      yield* engine.dispatch({
        commandId: cid(),
        deviceLabel: "test",
        command: Command.cases.RegisterWorkspace.make({ path: repo, name: null }),
      });
      const workspace = [...(yield* store.model).workspaces.values()][0]!;

      const fiber = yield* startReviewerSession({
        workspaceId: workspace.id,
        checkoutId: null,
        choice: ReviewerChoice.make({
          harness: "codex",
          model: "gpt-6-sol",
          effort: "high",
          daybreak: true,
        }),
        title: "Reviewer",
        subject,
        prompt: "<!-- polaris:reviewer -->\nreview",
      }).pipe(Effect.flip, Effect.forkChild);

      yield* Deferred.await(turnStarted);
      yield* TestClock.adjust(TURN_TIMEOUT);
      expect((yield* Fiber.join(fiber)).message).toBe(
        "The Reviewer took too long and was stopped."
      );
      yield* Deferred.await(interrupted);
      expect(driver.sessions[0]?.interrupts).toBe(1);
      const id = driver.sessions[0]!.options.sessionId;
      expect((yield* store.model).sessions.get(id)?.session.origin).toBe("reviewer");
      expect((yield* store.model).sessions.get(id)?.session.reviewSubject).toEqual(subject);
      expect((yield* store.model).sessions.get(id)?.session.daybreak).toBe(true);

      return driver.sessions[0]!.options.sessionId;
    }).pipe(Effect.provide(engine), Effect.provide(TestClock.layer()))
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* recoverReviewer;
      expect((yield* ReviewerSessions).has(reviewerId)).toBe(true);
    }).pipe(
      Effect.provide(Layer.mergeAll(EventStore.layerSqlite(filename), ReviewerSessions.layer))
    )
  );
}, 60_000);

import { expect, test } from "bun:test";
import { Command, CommandId } from "@polaris/protocol";
import { Context, Deferred, Effect, Fiber } from "effect";
import { CONTINUE_PROMPT } from "../../engine/decider.ts";
import { Engine } from "../../engine/Engine.ts";
import { RESET_HANDOFF_FAILED } from "../../engine/resetHandoff.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { HarnessEvent, type TurnInput } from "../../harness/HarnessDriver.ts";
import { EventStore } from "../../store/EventStore.ts";
import { wait } from "../delivery/testing.ts";
import {
  FIRST,
  FIRST_ATTEMPT,
  type HangingHarness,
  NEXT,
  STARTUP_ERROR,
  type WorkerEndsFixture,
  workerEnds,
} from "./workerEnds.testing.ts";

const runs = (input: TurnInput) => [
  HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt }),
];

/** Every Turn runs until the test ends it; an automatic Continue never returns, even interrupted. */
const hangingHarness = (): HangingHarness => {
  const entered = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();

  const fake = makeFakeDriver("codex", {
    onTurn: runs,
    interruptReply: Effect.suspend(() =>
      Deferred.isDoneUnsafe(entered) ? Effect.never : Effect.void
    ),
  });

  const wire = fake.driver;

  const driver = {
    ...fake,
    driver: {
      ...wire,
      open: (options: Parameters<typeof wire.open>[0]) =>
        wire.open(options).pipe(
          Effect.map((opened) => ({
            ...opened,
            sendTurn: (...args: Parameters<typeof opened.sendTurn>) =>
              args[0].prompt === CONTINUE_PROMPT
                ? Deferred.succeed(entered, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.uninterruptible
                  )
                : opened.sendTurn(...args),
          }))
        ),
    },
  };

  return { driver, lead: makeFakeDriver("codex", { onTurn: runs }), entered, release };
};

/** Well over a passing run; a wait that never comes true fails here. */
const LIMIT_MS = 30_000;

const places = ["local", "remote"] as const;

/** The Attempt settled with this reason, the Lead's next Turn says so, and the waiter has the slot. */
const expectEnded = Effect.fnUntraced(function* (
  f: WorkerEndsFixture,
  where: (typeof places)[number],
  state: "failed" | "lost",
  reason: string
) {
  if (where === "remote") expect(yield* f.relay).toHaveLength(1);

  const attempt = Effect.map(f.record, ({ graph }) =>
    graph.attempts.find((a) => a.id === FIRST_ATTEMPT)!
  );

  yield* wait(() => Effect.map(attempt, (current) => current.state !== "working"));
  const ended = yield* attempt;
  expect(ended.state).toBe(state);
  expect(ended.settleReason).toContain(reason);
  yield* f.advanceUntil(() => f.leadPrompts().some((prompt) => prompt.includes(reason)));
});

for (const where of places)
  for (const first of ["failed", "failed before a restart"] as const)
    test(
      `a ${where} worker whose startup ${first} settles failed and frees its slot (ENG-1414)`,
      () =>
        workerEnds(where, first, hangingHarness(), (f) =>
          Effect.gen(function* () {
            yield* expectEnded(
              f,
              where,
              "failed",
              first === "failed" ? "Worker Session failed before startup" : STARTUP_ERROR
            );
            yield* f.awaitPrompt(NEXT);
            expect(f.prompts(FIRST)).toEqual([]);
          })
        ),
      LIMIT_MS
    );

/** Archive needs no Turn in flight, so a silent worker's Turn, and any nudge after it, ends first. */
const archiveBetweenTurns = Effect.fnUntraced(function* (f: WorkerEndsFixture) {
  const engine = Context.get(f.worker, Engine);
  const store = Context.get(f.worker, EventStore);

  const command = Command.cases.ArchiveSession.make({
    sessionId: FIRST,
    deleteMergedBranch: false,
  });

  yield* wait(() =>
    Effect.gen(function* () {
      const turn = (yield* store.model).sessions.get(FIRST)!.turns.at(-1)!;

      if (turn.status === "working")
        f.driver
          .latest(FIRST)!
          .emit(HarnessEvent.TurnEnded({ turnId: turn.id, status: "completed", error: null }));

      return yield* engine
        .dispatch({
          commandId: CommandId.make(crypto.randomUUID()),
          deviceLabel: "test",
          command,
        })
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false)
        );
    })
  );
});

for (const where of places)
  test(
    `a ${where} worker archived mid-Attempt settles lost and frees its slot (ENG-1263)`,
    () =>
      workerEnds(where, "ready", hangingHarness(), (f) =>
        Effect.gen(function* () {
          yield* f.awaitPrompt(FIRST);
          expect(f.prompts(NEXT)).toEqual([]);
          yield* archiveBetweenTurns(f);
          yield* expectEnded(f, where, "lost", "Agent Session was archived");
          yield* f.awaitPrompt(NEXT);
        })
      ),
    LIMIT_MS
  );

for (const where of places)
  test(
    `a ${where} worker whose automatic Continue ignores its deadline fails and frees its slot (ENG-1364)`,
    () =>
      workerEnds(where, "alone", hangingHarness(), (f) =>
        Effect.gen(function* () {
          yield* f.awaitPrompt(FIRST);
          const store = Context.get(f.worker, EventStore);
          const record = Effect.map(store.model, (model) => model.sessions.get(FIRST)!);
          const now = yield* f.clock.currentTimeMillis;
          f.driver.latest(FIRST)!.emit(
            HarnessEvent.TurnEnded({
              turnId: (yield* record).turns[0]!.id,
              status: "failed",
              error: "Usage limit reached",
              limit: { resetsAt: new Date(now + 60_000).toISOString() },
            })
          );
          yield* wait(() => Effect.map(record, ({ session }) => session.state === "limited"));
          yield* f.advanceUntil(f.continueEntered);
          const waiter = yield* Effect.forkScoped(f.takeSlot);
          const started = yield* f.clock.currentTimeMillis;
          yield* f.clock.adjust("119 seconds");
          expect((yield* record).turns[0]!.status).toBe("working");
          yield* f.clock.adjust("1 second");
          yield* wait(() => Effect.map(record, ({ turns }) => turns[0]!.status === "failed"));
          yield* expectEnded(f, where, "failed", RESET_HANDOFF_FAILED);
          yield* Fiber.join(waiter);
          expect((yield* f.clock.currentTimeMillis) - started).toBeLessThan(180_000);
        })
      ),
    LIMIT_MS
  );

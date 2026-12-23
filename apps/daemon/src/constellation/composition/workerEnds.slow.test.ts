import { expect, test } from "bun:test";
import { Deferred, Effect } from "effect";
import { CONTINUE_PROMPT } from "../../engine/decider.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { HarnessEvent, type TurnInput } from "../../harness/HarnessDriver.ts";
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

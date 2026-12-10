import { afterEach, expect, test } from "bun:test";
import { TurnId } from "@polaris/protocol";
import { Deferred, Effect, Fiber, Result } from "effect";
import type { TurnDelivery } from "../HarnessDriver.ts";
import { makeCodexDriver } from "./CodexDriver.ts";
import { cleanup, scripted, sessionWith, turn } from "./testing/session.ts";

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

test("a Stop during Codex's Turn preparation keeps the prompt off app-server", async () => {
  const turnId = TurnId.make("stopped-during-start");
  const reading = Deferred.makeUnsafe<void>();
  const stopped = Deferred.makeUnsafe<void>();

  const delivery: TurnDelivery = {
    stopRequested: Effect.sync(() => Deferred.isDoneUnsafe(stopped)),
    awaitStop: Deferred.await(stopped),
    canDeliver: Effect.sync(() => !Deferred.isDoneUnsafe(stopped)),
    permissionMode: Effect.sync(() => (Deferred.isDoneUnsafe(stopped) ? null : "supervised")),
    selectArgvMode: () => {},
  };

  const { result, server } = await sessionWith(makeCodexDriver)(
    scripted((request, conn) => {
      if (request.method === "turn/start") conn.reply({ turn: turn("unexpected") });
    }),
    ({ session }) =>
      Effect.gen(function* () {
        const first = yield* session
          .sendTurn(
            {
              turnId,
              admitsStartupMemory: true,
              prompt: "Do not send this prompt",
              attachments: [],
              model: null,
              effort: null,
            },
            delivery
          )
          .pipe(Effect.result, Effect.forkChild);

        yield* Deferred.await(reading);
        yield* Deferred.succeed(stopped, undefined);

        return yield* Fiber.join(first);
      }),
    {
      sharedMemoryStartup: {
        turnId,
        read: Deferred.succeed(reading, undefined).pipe(
          Effect.andThen(Deferred.await(stopped)),
          Effect.as(undefined)
        ),
      },
    }
  );

  expect(server.requests("turn/start")).toEqual([]);
  expect(Result.isFailure(result) && result.failure.reconnectStopped).toBe(true);
});

import { expect, test } from "bun:test";
import { Deferred, Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import { pump } from "./socket.ts";

test("audio waits for WebSocket backpressure and splits a large chunk before sending", async () => {
  const sent: Array<string | Uint8Array> = [];
  const checked = Deferred.makeUnsafe<void>();
  let buffered = 128 * 1024;

  const socket = {
    readyState: Number(WebSocket.OPEN),
    get bufferedAmount() {
      Deferred.doneUnsafe(checked, Effect.void);

      return buffered;
    },
    send: (data: string | Uint8Array) => {
      sent.push(data);
    },
  };

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const writer = yield* pump(socket, Stream.make(new Uint8Array(100_000))).pipe(
          Effect.forkScoped
        );

        yield* Deferred.await(checked);
        yield* TestClock.adjust("30 millis");
        expect(sent).toEqual([]);
        buffered = 0;
        yield* TestClock.adjust("10 millis");
        yield* Fiber.join(writer);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );

  const audio = sent.filter((part) => part instanceof Uint8Array);
  expect(audio.map((part) => part.byteLength)).toEqual([32_000, 32_000, 32_000, 4000]);
  expect(sent.at(-1)).toBe(JSON.stringify({ type: "CloseStream" }));
});

test("a socket that closes during backpressure fails instead of dropping audio", async () => {
  const checked = Deferred.makeUnsafe<void>();

  const socket = {
    readyState: Number(WebSocket.OPEN),
    get bufferedAmount() {
      Deferred.doneUnsafe(checked, Effect.void);

      return 128 * 1024;
    },
    send: () => {},
  };

  const exit = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const writer = yield* pump(socket, Stream.make(new Uint8Array(2))).pipe(Effect.forkScoped);
        yield* Deferred.await(checked);
        socket.readyState = WebSocket.CLOSED;
        yield* TestClock.adjust("10 millis");

        return yield* Fiber.await(writer);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );

  expect(JSON.stringify(exit)).toContain('"reason":"provider-failed"');
});

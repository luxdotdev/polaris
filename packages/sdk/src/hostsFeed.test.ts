import { expect, test } from "bun:test";
import { Duration, Effect, Fiber, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { openPolaris } from "./client.ts";
import type { OpenTransport } from "./connection.ts";
import { HostUnreachable } from "./errors.ts";
import type { ParsedPairing } from "./pairing.ts";
import { createPolarisWith } from "./promise.ts";

const pairing: ParsedPairing = {
  hostId: "down-host",
  hostName: "Down Host",
  url: null,
  token: "pol_ext_test",
  name: "Test",
};

/** A Host that refuses every connection, counting the attempts. */
const refusing = (onAttempt?: () => Effect.Effect<void>) => {
  const attempts = { count: 0 };

  const openTransport: OpenTransport = () =>
    Effect.suspend(() => {
      attempts.count++;

      return (onAttempt ? onAttempt() : Effect.void).pipe(
        Effect.andThen(
          Effect.fail(new HostUnreachable({ hostId: pairing.hostId, detail: "refused" }))
        )
      );
    });

  return { attempts, openTransport };
};

const options = { pairings: [pairing], clientName: "test", maxReconnectDelay: 5 };

test("subscribeHosts keeps retrying a Host it hasn't reached yet, showing it disconnected", async () => {
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const tried = yield* Queue.unbounded<void>();

        const { attempts, openTransport } = refusing(() =>
          Queue.offer(tried, undefined).pipe(Effect.asVoid)
        );

        const polaris = yield* openPolaris(options, openTransport);

        const fiber = yield* polaris
          .subscribeHosts()
          .pipe(Stream.take(3), Stream.runCollect, Effect.forkScoped);

        yield* Queue.take(tried);
        yield* TestClock.adjust(Duration.millis(5));
        yield* Queue.take(tried);
        yield* TestClock.adjust(Duration.millis(5));
        yield* Queue.take(tried);
        const views = yield* Fiber.join(fiber);

        return {
          attempts: attempts.count,
          seen: views.map((list) => list[0]?.connected ?? true),
        };
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );

  expect(result.attempts).toBe(3);
  expect(result.seen).toEqual([false, false, false]);
});

test("subscribeHost fails at once on a Host it never reached", async () => {
  const { attempts, openTransport } = refusing();
  const client = await createPolarisWith(options, openTransport);

  const outcome = await (async () => {
    for await (const _ of client.subscribeHost(pairing.hostId)) return "emitted";

    return "ended";
  })().catch((error: Error) => error);

  await client.close();
  expect(outcome).toBeInstanceOf(HostUnreachable);
  expect(attempts.count).toBe(1);
});

test("with reconnect off, subscribeHosts shows an unreachable Host once and ends", async () => {
  const { attempts, openTransport } = refusing();
  const client = await createPolarisWith({ ...options, reconnect: false }, openTransport);
  const emitted: Array<string | undefined> = [];

  for await (const views of client.subscribeHosts()) emitted.push(views[0]?.error?.message);

  await client.close();
  expect(emitted).toHaveLength(1);
  expect(attempts.count).toBe(1);
});

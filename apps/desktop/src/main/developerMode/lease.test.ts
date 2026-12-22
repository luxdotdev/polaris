import { expect, test } from "bun:test";
import { DEFAULT_DEVELOPER_MODE } from "@polaris/protocol";
import { type Cause, Effect, Fiber, Queue, Stream } from "effect";
import { holdDeveloperModeLease, type LeaseSession } from "./lease.ts";

/** Every lease that opened or closed, in order. */
type Leases = Queue.Queue<string>;

/** A fake Host connection whose lease is open exactly while its stream runs. */
const host = (leases: Leases, name: string, capable = true): LeaseSession => ({
  capabilities: capable ? ["developer-mode"] : [],
  client: {
    "developerMode.lease": () =>
      Stream.concat(Stream.succeed(DEFAULT_DEVELOPER_MODE), Stream.never).pipe(
        Stream.onStart(Queue.offer(leases, `open ${name}`)),
        Stream.ensuring(Queue.offer(leases, `close ${name}`))
      ),
  },
});

test("Polaris Dev holds one lease per live connection, and lets it go when the connection does", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const leases = yield* Queue.unbounded<string>();
      const sessions = yield* Queue.unbounded<LeaseSession | null, Cause.Done>();
      const fiber = yield* Effect.forkChild(holdDeveloperModeLease(Stream.fromQueue(sessions)));

      yield* Queue.offer(sessions, host(leases, "first"));
      expect(yield* Queue.take(leases)).toBe("open first");

      // A reconnect to an older Daemon: the old lease is gone with its connection.
      yield* Queue.offer(sessions, host(leases, "older", false));
      expect(yield* Queue.take(leases)).toBe("close first");

      yield* Queue.offer(sessions, host(leases, "second"));
      expect(yield* Queue.take(leases)).toBe("open second");

      yield* Queue.offer(sessions, null);
      expect(yield* Queue.take(leases)).toBe("close second");

      // Holding ends only once every lease has, so nothing can still open after this.
      yield* Queue.end(sessions);
      yield* Fiber.join(fiber);
      expect(yield* Queue.size(leases)).toBe(0);
    })
  ));

test("a connection to an older Daemon takes no lease", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const leases = yield* Queue.unbounded<string>();

      // An open lease never ends, so finishing proves none was left running.
      yield* holdDeveloperModeLease(Stream.make(host(leases, "older", false)));

      expect(yield* Queue.size(leases)).toBe(0);
    })
  ));

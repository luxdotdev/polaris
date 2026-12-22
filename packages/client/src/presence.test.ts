import { expect, test } from "bun:test";
import { type Capability, PresenceLease, type UserPresence } from "@polaris/protocol";
import { type Cause, Effect, Fiber, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { type PresenceSession, reportPresence } from "./presence.ts";

/** A connection whose Daemon answers `presence.report` with `leaseMs`, recording each report. */
const connection = (
  name: string,
  log: Array<string>,
  reports: Queue.Queue<string>,
  leaseMs: number,
  capabilities: ReadonlyArray<Capability> = ["presence"]
): PresenceSession => ({
  capabilities,
  client: {
    "presence.report": ({ presence }: { readonly presence: UserPresence }) =>
      Effect.sync(() => {
        const entry = `${name}:${presence}`;
        log.push(entry);
        Queue.offerUnsafe(reports, entry);

        return new PresenceLease({ leaseMs: presence === "present" ? leaseMs : 0 });
      }),
  },
});

const withHarness = (
  body: (input: {
    readonly sessions: Queue.Queue<PresenceSession | null, Cause.Done>;
    readonly presence: Queue.Queue<UserPresence, Cause.Done>;
    readonly reports: Queue.Queue<string>;
    readonly finish: Effect.Effect<void>;
  }) => Effect.Effect<void>
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sessions = yield* Queue.unbounded<PresenceSession | null, Cause.Done>();
      const presence = yield* Queue.unbounded<UserPresence, Cause.Done>();
      const reports = yield* Queue.unbounded<string>();

      yield* Queue.offer(sessions, null);
      yield* Queue.offer(presence, "away");

      const fiber = yield* Effect.forkChild(
        reportPresence(Stream.fromQueue(sessions), Stream.fromQueue(presence))
      );

      yield* body({
        sessions,
        presence,
        reports,
        finish: Effect.gen(function* () {
          yield* Queue.end(sessions);
          yield* Queue.end(presence);
          yield* Fiber.join(fiber);
        }),
      });
    }).pipe(Effect.provide(TestClock.layer()))
  );

test("present is reported, renewed at half the lease, and ended with away", async () => {
  const log: Array<string> = [];

  await withHarness(({ sessions, presence, reports, finish }) =>
    Effect.gen(function* () {
      yield* Queue.offer(sessions, connection("mac", log, reports, 100));
      yield* Queue.offer(presence, "present");
      expect(yield* Queue.take(reports)).toBe("mac:present");

      yield* TestClock.adjust("49 millis");
      expect(yield* Queue.size(reports)).toBe(0);
      yield* TestClock.adjust("1 millis");
      expect(yield* Queue.take(reports)).toBe("mac:present");

      yield* TestClock.adjust("50 millis");
      expect(yield* Queue.take(reports)).toBe("mac:present");

      yield* Queue.offer(presence, "away");
      expect(yield* Queue.take(reports)).toBe("mac:away");
      yield* TestClock.adjust("500 millis");
      expect(yield* Queue.size(reports)).toBe(0);
      yield* finish;
    })
  );

  expect(log).toEqual(["mac:present", "mac:present", "mac:present", "mac:away"]);
});

test("a new connection while present is told at once; one while away is told nothing", async () => {
  const log: Array<string> = [];

  await withHarness(({ sessions, presence, reports, finish }) =>
    Effect.gen(function* () {
      yield* Queue.offer(presence, "present");
      yield* Queue.offer(sessions, connection("first", log, reports, 60_000));
      expect(yield* Queue.take(reports)).toBe("first:present");

      yield* Queue.offer(sessions, connection("second", log, reports, 60_000));
      expect(yield* Queue.take(reports)).toBe("second:present");

      yield* Queue.offer(presence, "away");
      expect(yield* Queue.take(reports)).toBe("second:away");

      yield* Queue.offer(sessions, connection("third", log, reports, 60_000));
      yield* finish;
    })
  );

  expect(log).toEqual(["first:present", "second:present", "second:away"]);
});

test("a Host without the presence capability is told nothing", async () => {
  const log: Array<string> = [];

  await Effect.runPromise(
    Effect.gen(function* () {
      const reports = yield* Queue.unbounded<string>();
      const old = connection("old", log, reports, 60_000, []);

      yield* reportPresence(Stream.make(old), Stream.make("away", "present", "away"));
    }).pipe(Effect.provide(TestClock.layer()))
  );

  expect(log).toEqual([]);
});

test("a repeated present is not reported again", async () => {
  const log: Array<string> = [];

  await Effect.runPromise(
    Effect.gen(function* () {
      const sessions = yield* Queue.unbounded<PresenceSession | null, Cause.Done>();
      const presence = yield* Queue.unbounded<UserPresence, Cause.Done>();
      const reports = yield* Queue.unbounded<string>();

      yield* Queue.offer(sessions, connection("mac", log, reports, 60_000));
      yield* Queue.offer(presence, "present");

      const fiber = yield* Effect.forkChild(
        reportPresence(Stream.fromQueue(sessions), Stream.fromQueue(presence))
      );

      expect(yield* Queue.take(reports)).toBe("mac:present");
      yield* Queue.offer(presence, "present");
      yield* Queue.offer(presence, "away");
      expect(yield* Queue.take(reports)).toBe("mac:away");

      yield* Queue.end(sessions);
      yield* Queue.end(presence);
      yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer()))
  );

  expect(log).toEqual(["mac:present", "mac:away"]);
});

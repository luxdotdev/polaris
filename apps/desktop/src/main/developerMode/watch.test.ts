import { expect, test } from "bun:test";
import { DeveloperMode } from "@polaris/protocol";
import { Effect, Fiber, Queue, Stream } from "effect";
import { makeHostDeveloperModes, type WatchSession } from "./watch.ts";

const mode = (stored: boolean) =>
  DeveloperMode.make({
    stored,
    leases: 0,
    fromSource: false,
    effective: stored,
    polarisWorkspaceId: null,
    polarisWorkspaceSource: null,
  });

/** A fake Host connection whose watch sends `values` and then stays open. */
const host = (values: ReadonlyArray<DeveloperMode>, capable = true): WatchSession => ({
  capabilities: capable ? ["developer-mode"] : [],
  client: {
    "developerMode.watch": () => Stream.concat(Stream.fromIterable(values), Stream.never),
  },
});

type Told = [hostKey: string, stored: boolean | null];

/** Everything subscribers are told, in order. */
const listen = Effect.fnUntraced(function* (modes: ReturnType<typeof makeHostDeveloperModes>) {
  const told = yield* Queue.unbounded<Told>();

  modes.subscribe((hostKey, m) => Queue.offerUnsafe(told, [hostKey, m === null ? null : m.stored]));

  return told;
});

test("each Host's value follows its watch, and is forgotten when it disconnects or is removed", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const modes = makeHostDeveloperModes();
      const told = yield* listen(modes);

      const sessions = yield* Queue.unbounded<WatchSession | null>();
      const fiber = yield* Effect.forkChild(modes.watch("studio", Stream.fromQueue(sessions)));

      yield* Queue.offer(sessions, host([mode(false), mode(true)]));
      expect(yield* Queue.take(told)).toEqual(["studio", false]);
      expect(yield* Queue.take(told)).toEqual(["studio", true]);
      expect(modes.current("studio")?.stored).toBe(true);
      expect(modes.all()).toEqual(new Map([["studio", mode(true)]]));

      yield* Queue.offer(sessions, null);
      expect(yield* Queue.take(told)).toEqual(["studio", null]);
      expect(modes.current("studio")).toBeNull();

      yield* Queue.offer(sessions, host([mode(false)]));
      expect(yield* Queue.take(told)).toEqual(["studio", false]);
      expect(modes.current("studio")?.stored).toBe(false);

      // Interrupting waits for the watch to end, so nothing can still be told after this.
      yield* Fiber.interrupt(fiber);

      expect(modes.current("studio")).toBeNull();
      expect(yield* Queue.takeAll(told)).toEqual([["studio", null]]);
    })
  ));

test("a connection to an older Daemon has no watch, so nothing is known about it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const modes = makeHostDeveloperModes();
      const told = yield* listen(modes);

      // An open watch never ends, so finishing proves none was left running.
      yield* modes.watch("studio", Stream.make(host([mode(true)], false)));

      expect(modes.current("studio")).toBeNull();
      expect(yield* Queue.size(told)).toBe(0);
    })
  ));

test.each([
  { ending: "ends", after: Stream.empty },
  { ending: "fails", after: Stream.fail(new Error("watch lost")) },
])("a Host's value is forgotten when its watch $ending on a live connection", ({ after }) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const modes = makeHostDeveloperModes();
      const told = yield* listen(modes);

      // The sessions stay open with the same connection: only the watch ends.
      const sessions = yield* Queue.unbounded<WatchSession | null>();
      const fiber = yield* Effect.forkChild(modes.watch("studio", Stream.fromQueue(sessions)));

      yield* Queue.offer(sessions, {
        capabilities: ["developer-mode"],
        client: {
          "developerMode.watch": () => Stream.concat(Stream.make(mode(true)), after),
        },
      });
      expect(yield* Queue.take(told)).toEqual(["studio", true]);
      expect(yield* Queue.take(told)).toEqual(["studio", null]);
      expect(modes.current("studio")).toBeNull();

      yield* Fiber.interrupt(fiber);
    })
  )
);

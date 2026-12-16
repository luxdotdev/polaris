import { describe, expect, test } from "bun:test";
import { Effect, Predicate } from "effect";
import { lostAnswer, type ThreadController, type ThreadState, openThread } from "./controller.ts";
import {
  ended,
  type FakeHost,
  makeFakeHost,
  sessionId,
  snapshot,
  started,
  stateChanged,
  turn,
} from "./daemon.testing.ts";
import { daemonThreadSource } from "./source.ts";

/** Waits for the controller's state to satisfy `ok`, or fails naming what it last held. */
const until = (thread: ThreadController, ok: (state: ThreadState) => boolean) =>
  Effect.gen(function* () {
    for (let i = 0; i < 400; i++) {
      if (ok(thread.get())) return thread.get();
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 5)));
    }

    return yield* Effect.die(new Error(`never reached; held ${JSON.stringify(thread.get())}`));
  });

const settle = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 40)));

const withThread = (run: (host: FakeHost, thread: ThreadController) => Effect.Effect<void>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* makeFakeHost();
        const source = daemonThreadSource({ live: host.live, capabilities: new Set() });
        const thread = openThread(source, sessionId, { hostName: "lucas-rpi" });

        yield* Effect.ensuring(
          run(host, thread),
          Effect.sync(() => thread.dispose())
        );
      })
    )
  );

describe("a send the Host applied before its answer was lost (20-6)", () => {
  /** Sends "run the tests" and loses its answer after the Host applied it. */
  const lose = (host: FakeHost, thread: ThreadController) =>
    Effect.gen(function* () {
      yield* host.push(snapshot([{ turn: turn(0) }]));
      yield* until(thread, (s) => s.fold !== null);
      thread.type("run the tests");
      host.dropNextAnswer();
      yield* Effect.promise(() => thread.submit());

      return (yield* until(thread, (s) => s.sends[0]?.status === "failed")).sends[0]!;
    });

  /** The next message goes as a Turn, not held as a follow-up. */
  const nextIsSent = (host: FakeHost, thread: ThreadController) =>
    Effect.gen(function* () {
      thread.type("then lint");
      yield* Effect.promise(() => thread.submit());
      yield* settle;
      expect(thread.get().queued).toEqual([]);
      expect(host.commands.map((c) => Predicate.isTagged(c, "SendTurn") && c.prompt)).toContain(
        "then lint"
      );
    });

  test("its bubble goes once the reconnect shows its Turn, and the next message is sent", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        const lost = yield* lose(host, thread);

        // The reconnect's Snapshot holds its Turn; a tap on the bubble as it goes does nothing.
        yield* host.push(
          snapshot([{ turn: turn(0) }, { turn: turn(1, { prompt: "run the tests" }) }])
        );
        yield* until(thread, (s) => s.fold?.session.turnCount === 2);
        expect(thread.get().sends).toEqual([]);
        thread.sendAgain(lost.id);
        yield* settle;
        expect(thread.get().sends).toEqual([]);
        expect(host.commands.length).toBe(1);
        yield* nextIsSent(host, thread);
      })
    ));

  test("Send again after a Turn that may not be its own settles, and the next message is sent", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        const lost = yield* lose(host, thread);

        // A Turn the outbox can't tell is its own: the bubble stays, and Send again reuses its id.
        yield* host.push(snapshot([{ turn: turn(0) }, { turn: turn(1) }]));
        yield* until(thread, (s) => s.fold?.session.turnCount === 2);
        expect(thread.get().sends.map((entry) => entry.status)).toEqual(["failed"]);
        thread.sendAgain(lost.id);
        yield* settle;
        expect(thread.get().sends).toEqual([]);
        expect(host.commandIds[1]).toBe(host.commandIds[0]);
        yield* nextIsSent(host, thread);
      })
    ));

  test("a refused retry keeps the lost send's id: the next Send again reuses it", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        const lost = yield* lose(host, thread);

        // The retry is refused: the Host may still hold the first try under its id.
        host.refuseNext("busy");
        thread.sendAgain(lost.id);
        yield* until(thread, (s) => s.sends[0]?.error === "busy");

        // Another message lands and its Turn starts before the user tries once more.
        yield* host.push(started(2, turn(1, { status: "working", endedAt: null, prompt: "lint" })));
        yield* until(thread, (s) => s.fold?.session.turnCount === 2);
        thread.sendAgain(lost.id);
        yield* settle;

        expect(host.commandIds).toEqual([host.commandIds[0]!, host.commandIds[0]!]);
      })
    ));

  test("a Turn that starts before the send's answer shows once, not again as a bubble", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* until(thread, (s) => s.fold !== null);
        host.holdDispatches();
        thread.type("run the tests");
        yield* Effect.promise(() => thread.submit());
        yield* host.push(
          started(2, turn(1, { status: "working", endedAt: null, prompt: "run the tests" }))
        );
        yield* until(thread, (s) => s.fold?.session.turnCount === 2);
        expect(thread.get().sends).toEqual([]);
        expect(thread.busy()).toBe(true);

        yield* host.releaseDispatches();
        yield* until(thread, () => !thread.busy());
        expect(thread.get().sends).toEqual([]);
      })
    ));

  test("a send on its way when the Host goes away shows queued until it is back", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* until(thread, (s) => s.fold !== null);
        host.holdDispatches();
        thread.type("run the tests");
        yield* Effect.promise(() => thread.submit());
        thread.hostLive(false);
        expect(thread.get().sends.map((entry) => entry.status)).toEqual(["queued"]);

        thread.hostLive(true);
        expect(thread.get().sends.map((entry) => entry.status)).toEqual(["sending"]);
        yield* host.releaseDispatches();
        yield* until(thread, (s) => s.sends[0]?.status === "sent");
      })
    ));

  test("a follow-up queued while a send is answered late goes once the answer lands", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* until(thread, (s) => s.fold !== null);
        host.holdDispatches();
        thread.type("run the tests");
        yield* Effect.promise(() => thread.submit());
        // Its Turn starts and ends before the answer: the next message waits for that answer.
        yield* host.push(
          snapshot([{ turn: turn(0) }, { turn: turn(1, { prompt: "run the tests" }) }])
        );
        yield* until(thread, (s) => s.fold?.session.turnCount === 2);
        thread.type("then lint");
        yield* Effect.promise(() => thread.submit());
        expect(thread.get().queued.map((entry) => entry.text)).toEqual(["then lint"]);

        yield* host.releaseDispatches();
        yield* until(thread, (s) => s.queued.length === 0);
        yield* settle;
        expect(
          host.commands.filter((c) => Predicate.isTagged(c, "SendTurn")).map((c) => c.prompt)
        ).toEqual(["run the tests", "then lint"]);
      })
    ));
});

describe("a follow-up whose answer was lost (20-6)", () => {
  test("a follow-up whose answer was lost goes under its id again, even after a refused retry", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(
          snapshot([{ turn: turn(0) }, { turn: turn(1, { status: "working", endedAt: null }) }], {
            state: "working",
          })
        );
        yield* until(thread, (s) => s.fold !== null);
        thread.type("then lint");
        thread.queue();
        host.dropNextAnswer();
        yield* host.push(ended(2, turn(1)));
        yield* host.push(stateChanged(3, "idle"));
        yield* until(thread, (s) => s.error === lostAnswer("lucas-rpi"));

        // The Host may hold it; its retry is refused, and the next one must still reuse its id.
        host.refuseNext("busy");
        yield* host.push(stateChanged(4, "idle"));
        yield* until(thread, (s) => s.error === "busy");
        yield* host.push(stateChanged(5, "idle"));
        yield* until(thread, (s) => s.queued.length === 0 && host.commandIds.length === 2);

        expect(host.commandIds[1]).toBe(host.commandIds[0]);
      })
    ));
});

/** Taking a steer back on Claude Code (ENG-1135): dropped from its queue, or already folded in. */
import { expect, test } from "bun:test";
import { SessionId, TurnId, TurnItem } from "@polaris/protocol";
import { type Duration, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeClaudeDriver } from "./ClaudeDriver.ts";
import { assistant, collectEvents, FakeClaude, result } from "./fakeClaude.ts";

const T1 = TurnId.make("turn-1");

/** A Turn in flight, steered once as `steer-1`; `prompt` and `steer` are what Claude Code got. */
const steered = async (recallWithin: Duration.Input = "2 seconds") => {
  const fake = new FakeClaude();
  const scope = Effect.runSync(Scope.make());

  const session = await Effect.runPromise(
    makeClaudeDriver({ query: fake.query, claudePath: () => "/opt/bin/claude", recallWithin })
      .open({
        sessionId: SessionId.make("s1"),
        cwd: "/work/repo",
        permissionMode: "full-access",
        model: null,
        effort: null,
        resumeCursor: null,
      })
      .pipe(Scope.provide(scope))
  );

  const collector = collectEvents(session.events);
  await Effect.runPromise(
    session.sendTurn({ turnId: T1, prompt: "fix it", attachments: [], model: null, effort: null })
  );
  const prompt = await fake.nextInput(0);
  await Effect.runPromise(session.steer("use tabs", [], "steer-1"));
  const steer = await fake.nextInput(1);
  const recall = (steerId = "steer-1") => Effect.runPromise(session.recallSteer!(steerId));

  const close = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await collector.join();
  };

  return {
    fake,
    session,
    events: collector.events,
    waitFor: collector.waitFor,
    prompt,
    steer,
    recall,
    close,
  };
};

const steersShown = (events: ReadonlyArray<HarnessEvent>) =>
  events.flatMap((e) =>
    HarnessEvent.$is("ItemCompleted")(e) && TurnItem.guards.UserMessage(e.item) ? [e.item] : []
  );

const errorsShown = (events: ReadonlyArray<HarnessEvent>) =>
  events.flatMap((e) =>
    HarnessEvent.$is("ItemCompleted")(e) && TurnItem.guards.Error(e.item) ? [e.item.message] : []
  );

const ends = (events: ReadonlyArray<HarnessEvent>) =>
  events.flatMap((e) => (HarnessEvent.$is("TurnEnded")(e) ? [e.status] : []));

test("a steer still in Claude Code's queue is withdrawn: the Turn neither shows nor waits for it", async () => {
  const { fake, events, waitFor, prompt, steer, recall, close } = await steered();

  try {
    expect(await recall()).toBe(true);
    expect(fake.cancelledMessages).toEqual([steer.uuid!]);

    fake.emit(assistant("m1", [{ type: "text", text: "Done." }]));
    fake.emit(result([prompt.uuid!]));
    await waitFor(() => ends(events).length === 1, "TurnEnded");

    expect(ends(events)).toEqual(["completed"]);
    expect(steersShown(events)).toEqual([]);
  } finally {
    await close();
  }
});

test("withdrawing the steer a finished Turn was waiting on ends the Turn", async () => {
  const { fake, events, waitFor, prompt, recall, close } = await steered();

  try {
    fake.emit(result([prompt.uuid!]));
    await fake.waitProcessed();

    expect(ends(events)).toEqual([]);
    expect(await recall()).toBe(true);
    await waitFor(() => ends(events).length === 1, "TurnEnded");

    expect(ends(events)).toEqual(["completed"]);
  } finally {
    await close();
  }
});

test("a steer Claude Code already dequeued is taken in: it lands, and the Turn waits for its answer", async () => {
  const { fake, events, waitFor, prompt, steer, recall, close } = await steered();

  try {
    fake.cancelReply = false;

    expect(await recall()).toBe(false);

    fake.emit(result([prompt.uuid!]));
    fake.emit({ ...steer, session_id: "claude-session-1", isReplay: true as const });
    await waitFor(() => steersShown(events).length === 1, "steer shown");

    expect(steersShown(events)).toMatchObject([{ id: `steer:${steer.uuid}`, text: "use tabs" }]);
    expect(ends(events)).toEqual([]);

    fake.emit(result([steer.uuid!]));
    await waitFor(() => ends(events).length === 1, "TurnEnded");
  } finally {
    await close();
  }
});

test("a steer already folded into the Turn is taken in without asking Claude Code", async () => {
  const { fake, events, waitFor, steer, recall, close } = await steered();

  try {
    fake.emit({ ...steer, session_id: "claude-session-1", isReplay: true as const });
    await waitFor(() => steersShown(events).length === 1, "steer shown");

    expect(await recall()).toBe(false);
    expect(await recall("steer-unknown")).toBe(false);
    expect(fake.cancelledMessages).toEqual([]);
  } finally {
    await close();
  }
});

test("a Claude Code that can't cancel a message fails the recall and keeps the steer", async () => {
  const { fake, events, waitFor, prompt, steer, recall, close } = await steered();

  try {
    fake.cancelReply = new Error("Unsupported control request: cancel_async_message");

    const failure = await recall().then(String, String);

    expect(failure).toContain("Could not take the steer back");

    fake.emit(result([prompt.uuid!]));
    fake.emit({ ...steer, session_id: "claude-session-1", isReplay: true as const });
    await waitFor(() => steersShown(events).length === 1, "steer shown");

    expect(ends(events)).toEqual([]);
  } finally {
    await close();
  }
});

test("a cancel Claude Code never answers is given up on: taken in, and the session still interrupts", async () => {
  const { fake, session, close } = await steered("2 seconds");

  try {
    fake.cancelReply = new Promise<boolean>(() => {});

    const answered = await Effect.runPromise(
      Effect.gen(function* () {
        const recalling = yield* Effect.forkChild(session.recallSteer!("steer-1"));
        yield* Effect.promise(() => fake.waitCancel(1));
        yield* TestClock.adjust("2 seconds");

        return yield* Fiber.join(recalling);
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(answered).toBe(false);

    await Effect.runPromise(session.interrupt);

    expect(fake.interrupts).toBe(1);
  } finally {
    await close();
  }
});

test("a steer Claude Code drops after the recall gave up stays in the Turn with what happened, and the Turn ends", async () => {
  const { fake, session, events, waitFor, prompt, steer, close } = await steered("2 seconds");

  try {
    const late = Promise.withResolvers<boolean>();
    fake.cancelReply = late.promise;

    const answered = await Effect.runPromise(
      Effect.gen(function* () {
        const recalling = yield* Effect.forkChild(session.recallSteer!("steer-1"));
        yield* Effect.promise(() => fake.waitCancel(1));
        yield* TestClock.adjust("2 seconds");

        return yield* Fiber.join(recalling);
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(answered).toBe(false);

    late.resolve(true);
    await late.promise;
    fake.emit(result([prompt.uuid!]));
    await waitFor(() => ends(events).length === 1, "TurnEnded");

    expect(ends(events)).toEqual(["completed"]);
    expect(steersShown(events)).toMatchObject([{ id: `dropped:${steer.uuid}`, text: "use tabs" }]);
    expect(errorsShown(events)).toEqual([
      "Claude Code dropped this steer after Polaris stopped waiting for its answer. It never reached the model.",
    ]);
  } finally {
    await close();
  }
});

test("a steer dropped after the recall was interrupted is recorded too", async () => {
  const { fake, session, events, waitFor, steer, close } = await steered();

  try {
    const late = Promise.withResolvers<boolean>();
    fake.cancelReply = late.promise;

    const recalling = Effect.runFork(session.recallSteer!("steer-1"));
    await fake.waitCancel(1);
    await Effect.runPromise(Fiber.interrupt(recalling));

    late.resolve(true);
    await waitFor(() => errorsShown(events).length === 1, "dropped error");

    expect(steersShown(events)).toMatchObject([{ id: `dropped:${steer.uuid}`, text: "use tabs" }]);
  } finally {
    await close();
  }
});

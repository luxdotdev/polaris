/** Taking a steer back on Claude Code (ENG-1135): dropped from its queue, or already folded in. */
import { expect, test } from "bun:test";
import { SessionId, TurnId, TurnItem } from "@polaris/protocol";
import { type Duration, Effect, Fiber, Scope, Stream } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeClaudeDriver } from "./ClaudeDriver.ts";
import { assistant, FakeClaude, result } from "./fakeClaude.ts";

const T1 = TurnId.make("turn-1");

const until = async (predicate: () => boolean) => {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await Bun.sleep(2);
  }

  throw new Error("timed out");
};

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

  const events: HarnessEvent[] = [];
  Effect.runFork(
    Stream.runForEach(session.events, (event) => Effect.sync(() => events.push(event)))
  );
  await Effect.runPromise(
    session.sendTurn({ turnId: T1, prompt: "fix it", attachments: [], model: null, effort: null })
  );
  const prompt = await fake.nextInput(0);
  await Effect.runPromise(session.steer("use tabs", [], "steer-1"));
  const steer = await fake.nextInput(1);
  const recall = (steerId = "steer-1") => Effect.runPromise(session.recallSteer!(steerId));

  return { fake, session, events, prompt, steer, recall };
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
  const { fake, events, prompt, steer, recall } = await steered();

  expect(await recall()).toBe(true);
  expect(fake.cancelledMessages).toEqual([steer.uuid!]);

  fake.emit(assistant("m1", [{ type: "text", text: "Done." }]));
  fake.emit(result([prompt.uuid!]));
  await until(() => ends(events).length === 1);

  expect(ends(events)).toEqual(["completed"]);
  expect(steersShown(events)).toEqual([]);
});

test("withdrawing the steer a finished Turn was waiting on ends the Turn", async () => {
  const { fake, events, prompt, recall } = await steered();

  fake.emit(result([prompt.uuid!]));
  await fake.waitProcessed();

  expect(ends(events)).toEqual([]);
  expect(await recall()).toBe(true);
  await until(() => ends(events).length === 1);

  expect(ends(events)).toEqual(["completed"]);
});

test("a steer Claude Code already dequeued is taken in: it lands, and the Turn waits for its answer", async () => {
  const { fake, events, prompt, steer, recall } = await steered();
  fake.cancelReply = false;

  expect(await recall()).toBe(false);

  fake.emit(result([prompt.uuid!]));
  fake.emit({ ...steer, session_id: "claude-session-1", isReplay: true as const });
  await until(() => steersShown(events).length === 1);

  expect(steersShown(events)).toMatchObject([{ id: `steer:${steer.uuid}`, text: "use tabs" }]);
  expect(ends(events)).toEqual([]);

  fake.emit(result([steer.uuid!]));
  await until(() => ends(events).length === 1);
});

test("a steer already folded into the Turn is taken in without asking Claude Code", async () => {
  const { fake, events, steer, recall } = await steered();

  fake.emit({ ...steer, session_id: "claude-session-1", isReplay: true as const });
  await until(() => steersShown(events).length === 1);

  expect(await recall()).toBe(false);
  expect(await recall("steer-unknown")).toBe(false);
  expect(fake.cancelledMessages).toEqual([]);
});

test("a Claude Code that can't cancel a message fails the recall and keeps the steer", async () => {
  const { fake, events, prompt, steer, recall } = await steered();
  fake.cancelReply = new Error("Unsupported control request: cancel_async_message");

  const failure = await recall().then(String, String);

  expect(failure).toContain("Could not take the steer back");

  fake.emit(result([prompt.uuid!]));
  fake.emit({ ...steer, session_id: "claude-session-1", isReplay: true as const });
  await until(() => steersShown(events).length === 1);

  expect(ends(events)).toEqual([]);
});

test("a cancel Claude Code never answers is given up on: taken in, and the session still interrupts", async () => {
  const { fake, session, recall } = await steered("30 millis");
  fake.cancelReply = new Promise<boolean>(() => {});

  expect(await recall()).toBe(false);

  await Effect.runPromise(session.interrupt);

  expect(fake.interrupts).toBe(1);
});

test("a steer Claude Code drops after the recall gave up stays in the Turn with what happened, and the Turn ends", async () => {
  const { fake, events, prompt, steer, recall } = await steered("30 millis");
  const late = Promise.withResolvers<boolean>();
  fake.cancelReply = late.promise;

  expect(await recall()).toBe(false);

  late.resolve(true);
  await late.promise;
  fake.emit(result([prompt.uuid!]));
  await until(() => ends(events).length === 1);

  expect(ends(events)).toEqual(["completed"]);
  expect(steersShown(events)).toMatchObject([{ id: `dropped:${steer.uuid}`, text: "use tabs" }]);
  expect(errorsShown(events)).toEqual([
    "Claude Code dropped this steer after Polaris stopped waiting for its answer. It never reached the model.",
  ]);
});

test("a steer dropped after the recall was interrupted is recorded too", async () => {
  const { fake, session, events, steer } = await steered();
  const late = Promise.withResolvers<boolean>();
  fake.cancelReply = late.promise;

  const recalling = Effect.runFork(session.recallSteer!("steer-1"));
  await until(() => fake.cancelledMessages.length === 1);
  await Effect.runPromise(Fiber.interrupt(recalling));

  late.resolve(true);
  await until(() => errorsShown(events).length === 1);

  expect(steersShown(events)).toMatchObject([{ id: `dropped:${steer.uuid}`, text: "use tabs" }]);
});

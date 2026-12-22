import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, SessionId, SessionPlacement, type TurnId } from "@polaris/protocol";
import { Clock, Duration, Effect, Layer, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { ConstellationHarness } from "../constellation/composition/attachments.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { CONTINUE_PROMPT } from "./decider.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  type FakeDriver,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

type Env = Engine | EventStore;

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const SESSION = SessionId.make("s-limited");

/** A session whose first Turn the Harness ended at a usage limit. */
const limitedSession = (
  driver: FakeDriver,
  limit: { resetsAt: string | null } | undefined,
  sessionId = SESSION
) =>
  Effect.gen(function* () {
    const repo = fakeRepo();
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));
    const workspace = [...model.workspaces.values()].find((w) => w.path === repo)!;
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: workspace.id,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Refactor the parser",
        attachments: [],
      })
    );
    yield* waitUntil(() => driver.latest(sessionId)?.turns.length === 1);
    const harness = driver.latest(sessionId)!;
    const turnId: TurnId = harness.turns[0]!.turnId;
    harness.emit(
      HarnessEvent.TurnEnded({
        turnId,
        status: "failed",
        error: "You've hit your limit · resets 2pm",
        limit,
      })
    );
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "limited");

    return turnId;
  });

const setResumeAtReset = (sessionId: SessionId, resumeAtReset: boolean) =>
  dispatch(Command.cases.SetResumeAtReset.make({ sessionId, resumeAtReset }));

/** The reset, on a TestClock that starts at 0 and only moves when a test adjusts it. */
const RESET_MS = 60_000;

const RESETS_AT = new Date(RESET_MS).toISOString();

/** The Engine's timers run on `clock`; the test's own waits stay on the live clock. */
const limitedLayer = (driver: FakeDriver, clock: TestClock.TestClock, filename?: string) =>
  engineLayer({
    filename: filename ?? join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [driver],
  }).pipe(Layer.provide(Layer.succeed(Clock.Clock)(clock)));

/** `clock`, noting every sleep the Engine starts on it (in milliseconds). */
const recording = (clock: TestClock.TestClock) => {
  const sleeps: Array<number> = [];
  const cancelled: Array<number> = [];

  const recorded: TestClock.TestClock = {
    ...clock,
    sleep: (duration) =>
      Effect.suspend(() => {
        const millis = Duration.toMillis(duration);
        sleeps.push(millis);

        return clock
          .sleep(duration)
          .pipe(Effect.onInterrupt(() => Effect.sync(() => void cancelled.push(millis))));
      }),
  };

  return { clock: recorded, sleeps, cancelled };
};

const runTimed = <A, E>(
  driver: FakeDriver,
  scenario: (time: ReturnType<typeof recording>) => Effect.Effect<A, E, Env>,
  configure: (clock: TestClock.TestClock) => Layer.Layer<Env> = (clock) =>
    limitedLayer(driver, clock)
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const time = recording(yield* TestClock.make({ warningDelay: "1 minute" }));

        return yield* scenario(time).pipe(Effect.provide(configure(time.clock)));
      })
    )
  );

test("a usage limit leaves the session Limited, with the reset time; nothing resumes by default", async () => {
  const driver = makeFakeDriver("claude");
  await runTimed(driver, ({ clock, sleeps }) =>
    Effect.gen(function* () {
      yield* limitedSession(driver, { resetsAt: RESETS_AT });
      const record = (yield* (yield* EventStore).model).sessions.get(SESSION)!;
      expect(record.session.limitResetsAt).toBe(RESETS_AT);
      expect(record.session.resumeAtReset).toBe(false);
      expect(record.turns.at(-1)?.status).toBe("interrupted");
      const control = SessionId.make("s-control");
      yield* limitedSession(driver, { resetsAt: new Date(RESET_MS * 2).toISOString() }, control);
      yield* setResumeAtReset(control, true);
      yield* waitUntil(() => sleeps.includes(RESET_MS * 2));
      // The watcher has reached the later control; it did not arm the first session.
      expect(sleeps).not.toContain(RESET_MS);
      yield* clock.adjust(RESET_MS * 2);
      yield* waitUntil(() => driver.latest(control)?.turns.at(-1)?.prompt === CONTINUE_PROMPT);
      expect((yield* (yield* EventStore).model).sessions.get(SESSION)!.session.state).toBe(
        "limited"
      );
      expect(driver.latest(SESSION)!.turns).toHaveLength(1);
    })
  );
});

test("the Harness's words alone are enough: no hint still reads as a usage limit", async () => {
  const driver = makeFakeDriver("claude");
  await run(
    engineLayer({ filename: join(tempDir(), "s.sqlite"), fakes: makeFakes(), drivers: [driver] }),
    Effect.gen(function* () {
      yield* limitedSession(driver, undefined);
      const model = yield* (yield* EventStore).model;
      expect(model.sessions.get(SESSION)!.session.limitResetsAt).toBeNull();
    })
  );
});

test("Resume at reset continues the same Turn at the reset, and a restart re-arms it", async () => {
  const filename = join(tempDir(), "state.sqlite");
  const before = makeFakeDriver("claude");
  let turnId: TurnId | undefined;

  await runTimed(
    before,
    () =>
      Effect.gen(function* () {
        turnId = yield* limitedSession(before, { resetsAt: RESETS_AT });
        yield* setResumeAtReset(SESSION, true);
        yield* waitFor((m) => m.sessions.get(SESSION)?.session.resumeAtReset === true);
        // The Daemon stops here, before the reset.
      }),
    (clock) => limitedLayer(before, clock, filename)
  );

  const after = makeFakeDriver("claude");
  await runTimed(
    after,
    ({ clock, sleeps }) =>
      Effect.gen(function* () {
        expect((yield* (yield* EventStore).model).sessions.get(SESSION)!.session.state).toBe(
          "limited"
        );
        yield* waitUntil(() => sleeps.includes(RESET_MS), undefined, "restart re-arms the reset");
        expect(after.sessions).toEqual([]);
        yield* clock.adjust(RESET_MS);
        yield* waitUntil(() => after.latest(SESSION)?.turns.length === 1);
        expect(after.latest(SESSION)!.turns[0]).toMatchObject({ turnId, prompt: CONTINUE_PROMPT });

        const events = yield* (yield* EventStore).readEvents({
          after: 0,
          upTo: (yield* (yield* EventStore).model).sequence,
          sessionId: SESSION,
        });

        const continued = events.findLast((e) => Predicate.isTagged(e.event, "TurnStarted"));
        expect(continued?.commandId).toStartWith("resume-at-reset:");
      }),
    (clock) => limitedLayer(after, clock, filename)
  );
});

test("an overdue standalone reset waits for the Daemon to restore worker admissions", async () => {
  const driver = makeFakeDriver("claude");
  await runTimed(
    driver,
    ({ clock, sleeps }) =>
      Effect.gen(function* () {
        const turnId = yield* limitedSession(driver, { resetsAt: RESETS_AT });
        yield* setResumeAtReset(SESSION, true);
        yield* clock.adjust(RESET_MS);
        expect(sleeps).not.toContain(RESET_MS);
        const store = yield* EventStore;
        expect((yield* store.model).sessions.get(SESSION)?.session.state).toBe("limited");
        yield* (yield* Engine).refreshLimitResumes!;
        yield* waitUntil(() => driver.latest(SESSION)?.turns.at(-1)?.prompt === CONTINUE_PROMPT);
        expect(driver.latest(SESSION)?.turns.at(-1)?.turnId).toBe(turnId);
      }),
    (clock) => limitedLayer(driver, clock).pipe(Layer.provide(ConstellationHarness.layer))
  );
});

test("turning Resume at reset off before the reset cancels it", async () => {
  const driver = makeFakeDriver("claude");
  await runTimed(driver, ({ clock, sleeps, cancelled }) =>
    Effect.gen(function* () {
      yield* limitedSession(driver, { resetsAt: RESETS_AT });
      yield* setResumeAtReset(SESSION, true);
      // Armed: the resume sleeps until the reset.
      yield* waitUntil(() => sleeps.includes(RESET_MS));
      yield* setResumeAtReset(SESSION, false);
      yield* waitUntil(() => cancelled.includes(RESET_MS));
      yield* clock.adjust(RESET_MS * 2);
      expect((yield* (yield* EventStore).model).sessions.get(SESSION)!.session.state).toBe(
        "limited"
      );
      expect(driver.latest(SESSION)!.turns).toHaveLength(1);
    })
  );
});

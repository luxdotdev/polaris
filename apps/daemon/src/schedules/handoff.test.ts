import { describe, expect, test } from "bun:test";
import {
  type Schedule,
  SCHEDULE_RECURRING_GRACE_SECONDS,
  ScheduleFiringOutcome,
  ScheduleTarget,
  SessionId,
  type TurnId,
} from "@polaris/protocol";
import { Duration, Effect, Predicate } from "effect";
import { deliveryReceipt } from "../engine/scheduleDelivery.ts";
import { makeFakeDriver, makeFakes, waitFor } from "../engine/testing.ts";
import { HarnessError, type HarnessDriver } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import {
  create,
  cron,
  daemon,
  firedAt,
  handedOffAt,
  registerWorkspace,
  run,
  scheduleInput,
  startedBy,
  startSession,
  stateFile,
  testClock,
} from "./live.testing.ts";

const at = (timestamp: string) => Date.parse(timestamp);

const AGENT = SessionId.make("s-agent");

const fixture = () => ({
  filename: stateFile(),
  driver: makeFakeDriver("claude"),
  fakes: makeFakes(),
  clock: testClock(),
});

type Fixture = ReturnType<typeof fixture>;

const withOpen = (f: Fixture, open: HarnessDriver["open"]): Fixture => ({
  ...f,
  driver: { ...f.driver, driver: { ...f.driver.driver, open } },
});

/** The same Host whose Harness never finishes opening: a restart lands mid-handoff. */
const hanging = (f: Fixture) => withOpen(f, () => Effect.never);

const failing = (f: Fixture) =>
  withOpen(f, () => Effect.fail(new HarnessError({ harness: "claude", message: "not signed in" })));

const failure = (schedule: Schedule) => {
  const outcome = schedule.lastFiring?.outcome;

  return Predicate.isTagged(outcome, "Failed") ? outcome.reason : null;
};

const opened = (turnId: TurnId) =>
  Effect.flatMap(EventStore, (store) =>
    store.hasCommandReceipt(deliveryReceipt("opening", turnId), "any")
  );

/** Until the Engine has recorded that it began opening the Harness for `turnId`. */
const untilOpened = (turnId: TurnId) =>
  Effect.gen(function* () {
    for (let tries = 0; tries < 200; tries++) {
      if (yield* opened(turnId)) return;
      yield* Effect.sleep(Duration.millis(10));
    }

    return yield* Effect.die(new Error(`the Harness never began opening for ${turnId}`));
  });

/** The Schedule's Turns the Harness was handed across every lifetime of the fake. */
const sent = (f: Fixture, message: string) =>
  f.driver.sessions.flatMap((s) => s.turns).filter((t) => t.prompt === message).length;

/** An agent's hourly Schedule into its own session, which is Working, so the firing queues. */
const queuedFiring = async (f: Fixture, graceSeconds = SCHEDULE_RECURRING_GRACE_SECONDS) => {
  await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

  return run(
    daemon(f),
    Effect.gen(function* () {
      const workspaceId = yield* registerWorkspace;
      yield* startSession(workspaceId, AGENT);

      const input = scheduleInput(workspaceId, {
        rule: cron("0 * * * *"),
        target: ScheduleTarget.cases.OwnSession.make({ sessionId: AGENT }),
        graceSeconds,
      });

      yield* create(input, { kind: "agentSession", sessionId: AGENT });
      yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
      const handed = yield* handedOffAt(input.scheduleId, "2026-12-10T16:00:00.000Z");

      return { input, turnId: handed.pending[0]!.turnId };
    })
  );
};

describe("a restart before the Harness opened: known not sent", () => {
  test("it is sent once more on start, and a second restart doesn't send it again", async () => {
    const f = fixture();
    const { input, turnId } = await queuedFiring(f);
    expect(sent(f, input.message)).toBe(0);

    // The retry's Harness hangs too: the second restart finds it opened, never delivered.
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T16:05:00Z")));

    const retried = await run(
      daemon(hanging(f)),
      Effect.gen(function* () {
        const handed = yield* waitFor(
          (m) =>
            m.schedules?.schedules.get(input.scheduleId)?.pending.some((h) => h.retried) ?? false,
          2000,
          "the retry's handoff"
        );

        const handoff = handed.schedules!.schedules.get(input.scheduleId)!.pending[0]!;
        expect(handoff.turnId).not.toBe(turnId);
        yield* untilOpened(handoff.turnId);

        return handoff.turnId;
      })
    );

    await run(
      daemon(f),
      Effect.gen(function* () {
        const settled = yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        expect(failure(settled)).toBe("interrupted");
        expect(settled.pending).toEqual([]);
        expect(settled.consecutiveFailures).toBe(0);
        expect(sent(f, input.message)).toBe(0);
        expect(yield* opened(retried)).toBe(true);
      })
    );
  });

  test("sent once more, it fires into the same session", async () => {
    const f = fixture();
    const { input, turnId } = await queuedFiring(f);
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T16:05:00Z")));

    await run(
      daemon(f),
      Effect.gen(function* () {
        const fired = yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        const outcome = fired.lastFiring?.outcome;
        expect(Predicate.isTagged(outcome, "Fired") && outcome.sessionId).toBe(AGENT);
        expect(Predicate.isTagged(outcome, "Fired") && outcome.turnId).not.toBe(turnId);
        expect(sent(f, input.message)).toBe(1);
      })
    );
  });

  test("past its grace period it is skipped as missed, not sent", async () => {
    const f = fixture();
    const { input } = await queuedFiring(f, 600);
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T16:20:00Z")));

    await run(
      daemon(f),
      Effect.gen(function* () {
        const skipped = yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        expect(skipped.lastFiring?.outcome).toEqual(
          ScheduleFiringOutcome.cases.Skipped.make({ reason: "missed" })
        );
        expect(sent(f, input.message)).toBe(0);
      })
    );
  });
});

describe("a restart after the Harness opened, before the prompt was sent", () => {
  test("is recorded interrupted, not sent again, and counts no failure", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

    const id = await run(
      daemon(hanging(f)),
      Effect.gen(function* () {
        const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 * * * *") });
        yield* create(input);
        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        const handed = yield* handedOffAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        const turnId = handed.pending[0]!.turnId;
        yield* untilOpened(turnId);

        return input.scheduleId;
      })
    );

    await Effect.runPromise(f.clock.setTime(at("2026-12-10T16:05:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const settled = yield* firedAt(id, "2026-12-10T16:00:00.000Z");
        expect(failure(settled)).toBe("interrupted");
        expect(settled).toMatchObject({
          state: "active",
          consecutiveFailures: 0,
          nextFiringAt: "2026-12-10T17:00:00.000Z",
          pending: [],
        });
        expect(yield* startedBy(id)).toHaveLength(1);
        expect(sent(f, "Check the nightly build")).toBe(0);
      })
    );
  });
});

test("a Harness that fails to open three times in a row pauses the Schedule", async () => {
  const f = fixture();
  await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

  await run(
    daemon(failing(f)),
    Effect.gen(function* () {
      const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 * * * *") });
      yield* create(input);
      let schedule: Schedule | undefined;

      for (const hour of ["16", "17", "18"]) {
        yield* f.clock.setTime(at(`2026-12-10T${hour}:00:00Z`));
        schedule = yield* firedAt(input.scheduleId, `2026-12-10T${hour}:00:00.000Z`);
        expect(failure(schedule)).toBe("start");
      }

      expect(schedule).toMatchObject({
        state: "paused",
        pauseReason: "failures",
        consecutiveFailures: 3,
        pending: [],
      });
    })
  );
});

describe("a restart after the prompt was sent, before the scheduler settled it", () => {
  test("reads the delivered receipt at boot and records it Fired, without sending it again", async () => {
    const f = fixture();
    const { input, turnId } = await queuedFiring(f);

    // As the Engine writes it once the prompt is sent, but the Host stops before the wake.
    await run(
      daemon(f),
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* store.commit({
          commandId: deliveryReceipt("delivered", turnId),
          internalReceipt: "schedule",
          recordRejection: false,
          decide: () => Effect.succeed([]),
        });
        const model = yield* store.model;
        expect(model.schedules?.schedules.get(input.scheduleId)?.pending[0]?.turnId).toBe(turnId);
      })
    );

    await Effect.runPromise(f.clock.setTime(at("2026-12-10T16:05:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const fired = yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        expect(fired.lastFiring?.outcome).toEqual(
          ScheduleFiringOutcome.cases.Fired.make({ sessionId: AGENT, turnId })
        );
        expect(fired).toMatchObject({ pending: [], consecutiveFailures: 0 });
        expect(sent(f, input.message)).toBe(0);
      })
    );
  });
});

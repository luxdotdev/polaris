/**
 * Random time jumps, refusals, Turn ends, pause/resume, edits, run-now retries and restarts drive
 * the real scheduler; its log must keep `safety` of the `schedules` module in `polaris.qnt`.
 */
import { expect, test } from "bun:test";
import {
  type CommandId,
  type DomainEvent,
  type EventEnvelope,
  type ScheduleId,
  SCHEDULE_FAILURE_LIMIT,
  SCHEDULE_MIN_INTERVAL_MINUTES,
  SCHEDULE_RECURRING_GRACE_SECONDS,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import fc from "fast-check";
import { makeFakeDriver, makeFakes } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { userActor } from "../transport/actor.ts";
import {
  create,
  cron,
  daemon,
  endTurn,
  permissivePolicy,
  registerWorkspace,
  run,
  runNow,
  scheduleInput,
  startedBy,
  stateFile,
  testClock,
} from "../schedules/live.testing.ts";
import { Schedules } from "../schedules/service.ts";
import { command } from "../schedules/testing.ts";
import { pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";

type Step =
  | { readonly kind: "advance"; readonly minutes: number }
  | { readonly kind: "finish" | "refuse" | "allow" | "pause" | "resume" | "runNow" | "replay" }
  | { readonly kind: "edit"; readonly variant: number }
  | { readonly kind: "restart" };

const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc
      .integer({ min: 1, max: 150 })
      .map((minutes) => ({ kind: "advance" as const, minutes })),
  },
  fc.integer({ min: 0, max: 2 }).map((variant) => ({ kind: "edit" as const, variant })),
  fc.constantFrom<Step>(
    { kind: "finish" },
    { kind: "refuse" },
    { kind: "allow" },
    { kind: "pause" },
    { kind: "resume" },
    { kind: "runNow" },
    { kind: "replay" },
    { kind: "restart" }
  )
);

// 00:30 EST on the DST morning: the rule's 01:59 EST and 03:00 EDT are a minute apart.
const START = Date.parse("2026-03-08T05:30:00Z");

const MINUTE = 60_000;

type ScheduleEvent = Extract<DomainEvent, { readonly scheduleId: ScheduleId }>;

const scheduleEvents = Effect.gen(function* () {
  const store = yield* EventStore;
  const model = yield* store.model;
  const events = yield* store.readEvents({ after: 0, upTo: model.sequence, sessionId: null });

  return events.filter((e): e is EventEnvelope & { readonly event: ScheduleEvent } =>
    Predicate.hasProperty(e.event, "scheduleId")
  );
}).pipe(Effect.orDie);

type Logged = EventEnvelope & { readonly event: ScheduleEvent };

const allEvents = Effect.gen(function* () {
  const store = yield* EventStore;

  return yield* store.readEvents({
    after: 0,
    upTo: (yield* store.model).sequence,
    sessionId: null,
  });
}).pipe(Effect.orDie);

/**
 * No automatic handoff while a session the Schedule started still has a Turn in flight, or
 * while an earlier handoff is unsettled.
 */
const checkOverlap = (log: ReadonlyArray<EventEnvelope>) => {
  const working = new Set<string>();
  const pending = new Set<string>();

  for (const { event } of log) {
    if (Predicate.isTagged(event, "TurnEnded")) working.delete(event.turn.sessionId);

    if (
      Predicate.isTagged(event, "ScheduleFired") ||
      Predicate.isTagged(event, "ScheduleFailed") ||
      Predicate.isTagged(event, "ScheduleSkipped")
    )
      pending.delete(event.scheduledFor);

    if (!Predicate.isTagged(event, "ScheduleHandedOff")) continue;
    const { handoff } = event;

    if (!handoff.manual && !handoff.retried) {
      expect([...working]).toEqual([]);
      expect([...pending]).toEqual([]);
    }

    working.add(handoff.sessionId);
    pending.add(handoff.scheduledFor);
  }
};

/** An occurrence's message reaches the Harness at most once, across restarts and retries. */
const checkDelivered = (world: World, model: ReadModel) => {
  const actors = new Map(
    [...model.sessions.values()].flatMap((record) => record.turns.map((t) => [t.id, t.actor]))
  );

  const sent = world.f.driver.sessions
    .flatMap((session) => session.turns)
    .map((turn) => actors.get(turn.turnId))
    .flatMap((actor) => (Predicate.isTagged(actor, "Schedule") ? [actor.scheduledFor] : []));

  expect(sent.length).toBe(new Set(sent).size);
};

/** The edits a step makes: back to the DST rule, every half hour, or an end a few minutes off. */
const edits = (now: number) => [
  { rule: cron("0,59 1,3 * * *") },
  { rule: cron("*/30 * * * *") },
  { endsAt: new Date(now + 3 * MINUTE).toISOString() },
];

/** The first automatic attempt at each occurrence: its handoff, or an outcome with none. */
const attempts = (log: ReadonlyArray<Logged>) => {
  const handed = new Set<string>();

  return log.flatMap(({ event, occurredAt, sequence }) => {
    if (Predicate.isTagged(event, "ScheduleHandedOff")) {
      if (event.handoff.manual || handed.has(event.handoff.scheduledFor)) return [];
      handed.add(event.handoff.scheduledFor);

      return [{ occurredAt, sequence, scheduledFor: event.handoff.scheduledFor }];
    }

    const outcome =
      Predicate.isTagged(event, "ScheduleFired") || Predicate.isTagged(event, "ScheduleFailed");

    return outcome && !event.manual && !handed.has(event.scheduledFor)
      ? [{ occurredAt, sequence, scheduledFor: event.scheduledFor }]
      : [];
  });
};

/** Automatic firings: never while paused, one per occurrence, 5 elapsed minutes apart, in grace. */
const checkAutomatic = (log: ReadonlyArray<Logged>) => {
  let last: number | undefined;
  const fired = new Set<string>();

  for (const { event } of log)
    if (Predicate.isTagged(event, "ScheduleFired") && !event.manual) {
      expect(fired.has(event.scheduledFor)).toBe(false);
      fired.add(event.scheduledFor);
    }

  const pausedAt = (sequence: number) => {
    let paused = false;

    for (const { event, sequence: at } of log) {
      if (at >= sequence) break;

      if (Predicate.isTagged(event, "SchedulePaused")) paused = true;

      if (Predicate.isTagged(event, "ScheduleResumed")) paused = false;
    }

    return paused;
  };

  for (const { scheduledFor, occurredAt, sequence } of attempts(log)) {
    expect(pausedAt(sequence)).toBe(false);
    const at = Date.parse(scheduledFor);

    if (last !== undefined)
      expect(at - last).toBeGreaterThanOrEqual(SCHEDULE_MIN_INTERVAL_MINUTES * MINUTE);
    last = at;
    expect(Date.parse(occurredAt) - at).toBeLessThanOrEqual(
      SCHEDULE_RECURRING_GRACE_SECONDS * 1000
    );
  }
};

/** Each run-now id records one outcome; a replay records none. */
const manualOutcomes = (log: ReadonlyArray<Logged>) =>
  log.filter(
    ({ event }) =>
      (Predicate.isTagged(event, "ScheduleFired") || Predicate.isTagged(event, "ScheduleFailed")) &&
      event.manual
  ).length;

interface World {
  readonly f: ReturnType<typeof fixture>;
  refusing: boolean;
  now: number;
  scheduleId: ScheduleId | null;
  readonly used: Array<CommandId>;
}

const fixture = () => ({
  filename: stateFile(),
  driver: makeFakeDriver("claude"),
  fakes: makeFakes(),
  clock: testClock(),
});

/** The timer's pass for `now` is done: the next firing is later, or there is none. */
const passed = (world: World, id: ScheduleId) =>
  Effect.map(
    Effect.flatMap(EventStore, (store) => store.model),
    (m) => {
      const s = m.schedules?.schedules.get(id);

      return s === undefined || s.nextFiringAt === null || Date.parse(s.nextFiringAt) > world.now;
    }
  );

// A TestClock wakes only sleepers set before it moved, so it is set again until the pass is done.
const settle = (world: World, id: ScheduleId) =>
  Effect.gen(function* () {
    for (let tries = 0; tries < 300; tries++) {
      yield* world.f.clock.setTime(world.now);

      if (yield* passed(world, id)) return;
      yield* Effect.sleep(10);
    }

    return yield* Effect.die(new Error("the timer's pass never settled"));
  });

const finish = (world: World, id: ScheduleId) =>
  Effect.gen(function* () {
    for (const { session } of yield* startedBy(id))
      if (session.state === "working") yield* endTurn(world.f.driver, session.id);
  });

const perform = (world: World, id: ScheduleId, s: Exclude<Step, { kind: "restart" }>) =>
  Effect.gen(function* () {
    const schedules = yield* Schedules;

    switch (s.kind) {
      case "advance":
        world.now += s.minutes * MINUTE;

        return yield* settle(world, id);
      case "finish":
        return yield* finish(world, id);
      case "refuse":
      case "allow":
        world.refusing = s.kind === "refuse";

        return;
      case "pause":
        return yield* schedules.pause(id, userActor, command()).pipe(Effect.asVoid);
      case "resume":
        yield* Effect.exit(schedules.resume(id, userActor, command()));

        return yield* settle(world, id);
      case "runNow": {
        const fresh = command();
        world.used.push(fresh);

        return yield* runNow(id, fresh).pipe(Effect.asVoid);
      }

      case "replay":
        if (world.used.length > 0) yield* runNow(id, world.used.at(-1)!);

        return;
      case "edit":
        yield* Effect.exit(
          schedules.change(id, edits(world.now)[s.variant]!, userActor, command())
        );

        return yield* settle(world, id);
    }
  });

const segment = (world: World, steps: ReadonlyArray<Exclude<Step, { kind: "restart" }>>) =>
  Effect.gen(function* () {
    if (world.scheduleId === null) {
      const input = scheduleInput(yield* registerWorkspace, {
        rule: cron("0,59 1,3 * * *"),
        zone: "America/New_York",
      });

      world.scheduleId = (yield* create(input)).id;
    }

    const id = world.scheduleId;
    yield* settle(world, id);

    for (const s of steps) yield* perform(world, id, s);
    const schedule = (yield* (yield* EventStore).model).schedules!.schedules.get(id)!;

    if (schedule.state === "active") {
      expect(schedule.consecutiveFailures).toBeLessThan(SCHEDULE_FAILURE_LIMIT);
      expect(schedule.nextFiringAt).not.toBeNull();
    }

    const log = yield* scheduleEvents;
    checkAutomatic(log);
    checkOverlap(yield* allEvents);
    checkDelivered(world, yield* (yield* EventStore).model);
    expect(manualOutcomes(log)).toBe(world.used.length);
  });

const play = async (steps: ReadonlyArray<Step>) => {
  const world: World = { f: fixture(), refusing: false, now: START, scheduleId: null, used: [] };

  const policy = permissivePolicy(() =>
    world.refusing ? { reason: "revoked", detail: "revoked" } : null
  );

  const segments: Array<Array<Exclude<Step, { kind: "restart" }>>> = [[]];

  for (const s of steps) {
    if (s.kind === "restart") segments.push([]);
    else segments.at(-1)!.push(s);
  }

  await Effect.runPromise(world.f.clock.setTime(START));

  // Each segment is one Daemon run; a restart starts the next on the same database.
  for (const steps of segments) await run(daemon({ ...world.f, policy }), segment(world, steps));
};

test(
  "the real scheduler keeps the schedules safety properties",
  async () => {
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 4, maxLength: 24 }), play), {
      numRuns: pbtRuns(12),
      ...pbtSeed(),
    });
  },
  pbtTimeout(pbtRuns(12), 4000)
);

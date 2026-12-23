/**
 * Random time jumps, refusals, Turn ends, pause/resume, edits, run-now retries and restarts drive
 * the real scheduler; its log must keep `safety` of the `schedules` module in `polaris.qnt`.
 */
import { expect, test } from "bun:test";
import {
  type CommandId,
  type DomainEvent,
  type EventEnvelope,
  type Schedule,
  type ScheduleId,
  type TurnId,
  SCHEDULE_FAILURE_LIMIT,
  SCHEDULE_MIN_INTERVAL_MINUTES,
  SCHEDULE_RECURRING_GRACE_SECONDS,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import fc from "fast-check";
import { makeFakeDriver, makeFakes } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { observeSends } from "../schedules/driver.testing.ts";
import { requestReceipt } from "../schedules/firing.ts";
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
import { pbtAssert, pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";
import { settlesInProperty } from "./propertyWait.testing.ts";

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

const scheduleEvents = (log: ReadonlyArray<EventEnvelope>) =>
  log.filter((e): e is EventEnvelope & { readonly event: ScheduleEvent } =>
    Predicate.hasProperty(e.event, "scheduleId")
  );

type Logged = EventEnvelope & { readonly event: ScheduleEvent };

const snapshot = Effect.gen(function* () {
  const store = yield* EventStore;
  const model = yield* store.model;

  const log = yield* store.readEvents({
    after: 0,
    upTo: model.sequence,
    sessionId: null,
    eventTypes: [
      "ScheduleCancelled",
      "SchedulePaused",
      "ScheduleResumed",
      "ScheduleHandedOff",
      "ScheduleFailed",
      "ScheduleSkipped",
      "ScheduleFired",
      "TurnQueued",
      "TurnStarted",
      "TurnEnded",
    ],
    includeAllStreams: true,
  });

  return { model, log };
}).pipe(Effect.orDie);

const terminal = (event: DomainEvent) =>
  Predicate.isTagged(event, "ScheduleFired") ||
  Predicate.isTagged(event, "ScheduleFailed") ||
  Predicate.isTagged(event, "ScheduleSkipped");

/** The new log must always name its firing; only older Hosts omitted this field. */
const idOf = (record: { readonly firingId?: string }) => {
  if (record.firingId === undefined) throw new Error("Missing firing id on a fresh Schedule event");

  return record.firingId;
};

/**
 * No automatic handoff while a session the Schedule started still has a Turn in flight, or
 * while an earlier handoff is unsettled.
 */
const checkOverlap = (log: ReadonlyArray<EventEnvelope>) => {
  const working = new Set<string>();
  const pending = new Set<string>();

  for (const { event } of log) {
    if (Predicate.isTagged(event, "TurnEnded")) working.delete(event.turn.sessionId);

    if (terminal(event)) pending.delete(idOf(event));

    if (!Predicate.isTagged(event, "ScheduleHandedOff")) continue;
    const { handoff } = event;

    if (!handoff.manual) {
      expect([...working]).toEqual([]);
      expect([...pending]).toEqual([]);
    }

    working.add(handoff.sessionId);
    pending.add(idOf(handoff));
  }
};

/** Cancellation names all pending firings in one terminal event. */
const checkCleared = (
  ids: readonly string[] | undefined,
  pending: Set<string>,
  outcomes: Set<string>
) => {
  expect(ids?.toSorted()).toEqual([...pending].sort());

  for (const id of pending) outcomes.add(id);

  pending.clear();
};

/** Admission and its Turn share a commit; an outcome clears exactly its id, never its timestamp. */
const checkFirings = (log: ReadonlyArray<EventEnvelope>, schedule: Schedule | undefined) => {
  const pending = new Set<string>();
  const outcomes = new Set<string>();
  const turns = new Map<TurnId, string>();
  const admissions = new Map<TurnId, CommandId | null>();

  for (const { event, commandId } of log) {
    if (Predicate.isTagged(event, "TurnQueued") || Predicate.isTagged(event, "TurnStarted"))
      admissions.set(event.turn.id, commandId);

    if (Predicate.isTagged(event, "ScheduleHandedOff")) {
      const id = idOf(event.handoff);
      expect(admissions.get(event.handoff.turnId)).toBe(commandId);
      expect(id === commandId).toBe(true);
      expect(pending.has(id) || outcomes.has(id)).toBe(false);
      pending.add(id);
      turns.set(event.handoff.turnId, id);
    }

    if (Predicate.isTagged(event, "ScheduleCancelled"))
      checkCleared(event.clearedFiringIds, pending, outcomes);

    if (!terminal(event)) continue;
    const id = idOf(event);
    expect(outcomes.has(id)).toBe(false);

    if (Predicate.isTagged(event, "ScheduleFired")) {
      expect(pending.has(id)).toBe(true);
      expect(event.turnId === null ? null : turns.get(event.turnId)).toBe(id);
    }

    pending.delete(id);
    outcomes.add(id);
  }

  expect(schedule?.pending.map(idOf).sort() ?? []).toEqual([...pending].sort());

  return turns;
};

/** Look up each actual Harness send by its admitted Turn, not its actor's wall-clock instant. */
const checkDelivered = (world: World, turns: ReadonlyMap<TurnId, string>) => {
  const ids = world.f.driver.sessions.flatMap((session) =>
    session.turns.map((turn) => {
      const id = turns.get(turn.turnId);

      if (id === undefined) throw new Error(`Harness received an unadmitted Turn: ${turn.turnId}`);

      return id;
    })
  );

  expect(ids.length).toBe(new Set(ids).size);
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
      if (event.handoff.manual) return [];
      handed.add(idOf(event.handoff));

      return [{ occurredAt, sequence, scheduledFor: event.handoff.scheduledFor }];
    }

    const outcome =
      Predicate.isTagged(event, "ScheduleFired") || Predicate.isTagged(event, "ScheduleFailed");

    return outcome && !event.manual && !handed.has(idOf(event))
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
  log.flatMap(({ event }) =>
    terminal(event) && event.manual ? [{ id: idOf(event), at: event.scheduledFor }] : []
  );

interface World {
  readonly f: ReturnType<typeof fixture>;
  refusing: boolean;
  now: number;
  scheduleId: ScheduleId | null;
  readonly used: Array<{ readonly request: CommandId; readonly at: string }>;
}

const fixture = () => ({
  filename: stateFile(),
  driver: observeSends(makeFakeDriver("claude")),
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
    const context = yield* Effect.context<EventStore>();

    const pass = world.f.clock.setTime(world.now).pipe(Effect.andThen(passed(world, id)));

    yield* Effect.promise(() =>
      settlesInProperty(
        () => Effect.runPromiseWith(context)(pass),
        () => "the timer's pass",
        10
      )
    );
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
        world.used.push({ request: fresh, at: new Date(world.now).toISOString() });

        return yield* runNow(id, fresh).pipe(Effect.asVoid);
      }

      case "replay":
        if (world.used.length > 0) yield* runNow(id, world.used.at(-1)!.request);

        return;
      case "edit":
        yield* Effect.exit(
          schedules.change(id, edits(world.now)[s.variant]!, userActor, command())
        );

        return yield* settle(world, id);
    }
  });

const segment = (
  world: World,
  steps: ReadonlyArray<Exclude<Step, { kind: "restart" }>>,
  cancelAtEnd: boolean
) =>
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
    const { model, log } = yield* snapshot;
    const schedule = model.schedules!.schedules.get(id)!;

    if (schedule.state === "active") {
      expect(schedule.consecutiveFailures).toBeLessThan(SCHEDULE_FAILURE_LIMIT);
      expect(schedule.nextFiringAt !== null || schedule.pending.length > 0).toBe(true);
    }

    const events = scheduleEvents(log);
    checkAutomatic(events);
    checkOverlap(log);
    checkDelivered(world, checkFirings(log, schedule));
    expect(manualOutcomes(events)).toEqual(
      world.used.map(({ request, at }) => ({ id: requestReceipt(request), at }))
    );

    if (cancelAtEnd) {
      yield* (yield* Schedules).cancel(id, userActor, command());
      const after = yield* snapshot;
      expect(after.model.schedules!.schedules.has(id)).toBe(false);
      checkFirings(after.log, after.model.schedules!.schedules.get(id));
    }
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
  for (const steps of segments)
    await run(daemon({ ...world.f, policy }), segment(world, steps, steps === segments.at(-1)));

  return world.f.driver.sessions.flatMap((session) => session.turns).length;
};

test(
  "the real scheduler keeps the schedules safety properties",
  async () => {
    await pbtAssert(
      import.meta.path,
      fc.asyncProperty(fc.array(step, { minLength: 4, maxLength: 24 }), async (steps) => {
        await play(steps);
      }),
      {
        numRuns: pbtRuns(12),
        ...pbtSeed(),
      }
    );
  },
  pbtTimeout(pbtRuns(12), 4000)
);

// Distinct run-now requests may arrive in the same millisecond, unlike automatic occurrences.
test("same-clock manual sends keep their firing ids across replay and restart", async () => {
  const sent = await play([
    { kind: "runNow" },
    { kind: "runNow" },
    { kind: "replay" },
    { kind: "restart" },
    { kind: "replay" },
  ]);

  expect(sent).toBe(2);
});

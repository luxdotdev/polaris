/** The in-memory layers are what other modules' tests stand on: these pin what they promise. */
import { expect, test } from "bun:test";
import {
  ScheduleFiringOutcome,
  ScheduleId,
  ScheduleLimit,
  ScheduleRule,
  ScheduleShortId,
  ScheduleTarget,
  ScheduleTimeReading,
  ScheduleTooOften,
  ScheduleUnknown,
  SessionId,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { type Actor, userActor } from "../transport/actor.ts";
import { Schedules } from "./service.ts";
import { command, schedulesTest, scheduleTimeReaderTest, TEST_NOW } from "./testing.ts";
import { ScheduleTimeReader } from "./timeReader.ts";

const maker: Actor = { kind: "agentSession", sessionId: SessionId.make("maker") };

const sundays = ScheduleRule.cases.Cron.make({ expression: "0 12 * * 0" });

const input = (id: string, rule: ScheduleRule = sundays) => ({
  scheduleId: ScheduleId.make(id),
  workspaceId: WorkspaceId.make("w"),
  message: "Triage the new issues",
  rule,
  zone: "America/New_York",
  target: ScheduleTarget.cases.OwnSession.make({ sessionId: SessionId.make("maker") }),
});

const withSchedules = <A, E>(
  options: Parameters<typeof schedulesTest>[0],
  use: (schedules: Schedules["Service"]) => Effect.Effect<A, E>
) => Effect.runPromise(Effect.flatMap(Schedules, use).pipe(Effect.provide(schedulesTest(options))));

test("a cron's next firing is its wall-clock time in the Schedule's zone, across DST", () =>
  withSchedules({}, (schedules) =>
    Effect.gen(function* () {
      const winter = yield* schedules.create(input("a"), userActor, command());

      expect(TEST_NOW).toBe("2026-12-10T15:00:00.000Z");
      expect(winter.nextFiringAt).toBe("2026-12-13T17:00:00.000Z");
    })
  ).then(() =>
    withSchedules({ now: "2027-06-01T00:00:00.000Z" }, (schedules) =>
      Effect.map(schedules.create(input("a"), userActor, command()), (summer) =>
        expect(summer.nextFiringAt).toBe("2027-06-06T16:00:00.000Z")
      )
    )
  ));

test("a retried create makes one Schedule; grace follows the kind of rule", () =>
  withSchedules({}, (schedules) =>
    Effect.gen(function* () {
      const once = ScheduleRule.cases.Once.make({ at: "2026-12-11T09:00:00.000Z" });
      const first = yield* schedules.create(input("a"), userActor, command());

      const again = yield* schedules.create(
        { ...input("a"), message: "Different" },
        userActor,
        command()
      );

      const oneOff = yield* schedules.create(input("b", once), userActor, command());

      expect(again).toEqual(first);
      expect([first.shortId, oneOff.shortId]).toEqual(
        ["s1", "s2"].map((id) => ScheduleShortId.make(id))
      );
      expect([first.graceSeconds, oneOff.graceSeconds]).toEqual([3600, null]);
      expect(oneOff.nextFiringAt).toBe(once.at);
      expect((yield* schedules.list({}, userActor)).schedules).toHaveLength(2);
    })
  ));

test("an agent is refused past its limit until one is paused; the user is never counted", () =>
  withSchedules({ agentLimit: 2 }, (schedules) =>
    Effect.gen(function* () {
      yield* schedules.create(input("a"), maker, command());
      const second = yield* schedules.create(input("b"), maker, command());

      expect(yield* Effect.flip(schedules.create(input("c"), maker, command()))).toEqual(
        new ScheduleLimit({ limit: 2 })
      );
      yield* schedules.create(input("u1"), userActor, command());
      yield* schedules.create(input("u2"), userActor, command());
      yield* schedules.create(input("u3"), userActor, command());

      const paused = yield* schedules.pause(second.shortId, maker, command());

      expect(paused).toMatchObject({
        state: "paused",
        pauseReason: "requested",
        nextFiringAt: null,
      });
      yield* schedules.create(input("c"), maker, command());
      expect(yield* Effect.flip(schedules.resume(second.id, maker, command()))).toBeInstanceOf(
        ScheduleLimit
      );
    })
  ));

test("an unknown id and another agent's Schedule are the same refusal", () =>
  withSchedules({}, (schedules) =>
    Effect.gen(function* () {
      const made = yield* schedules.create(input("a"), maker, command());
      const stranger: Actor = { kind: "agentSession", sessionId: SessionId.make("stranger") };

      expect(yield* Effect.flip(schedules.runNow(made.id, stranger, command()))).toEqual(
        new ScheduleUnknown({ id: made.id })
      );
      expect(
        yield* Effect.flip(schedules.pause(ScheduleShortId.make("s9"), maker, command()))
      ).toEqual(new ScheduleUnknown({ id: "s9" }));
    })
  ));

test("run now records a manual firing into the target and leaves the rule's next time alone", () =>
  withSchedules({}, (schedules) =>
    Effect.gen(function* () {
      const made = yield* schedules.create(input("a"), maker, command());
      const before = (yield* schedules.list({}, maker)).sequence;
      const ran = yield* schedules.runNow(made.shortId, maker, command());

      expect(ran.lastFiring).toMatchObject({
        manual: true,
        outcome: ScheduleFiringOutcome.cases.Fired.make({
          sessionId: SessionId.make("maker"),
          turnId: null,
        }),
      });
      expect(ran.nextFiringAt).toBe(made.nextFiringAt);
      expect((yield* schedules.list({}, maker)).sequence).toBeGreaterThan(before);
    })
  ));

test("the time check hook refuses a create and a change with its error", () => {
  const tooOften = new ScheduleTooOften({ minimumMinutes: 5 });
  const everyMinute = ScheduleRule.cases.Cron.make({ expression: "* * * * *" });

  return withSchedules(
    {
      refuse: ({ rule }) =>
        Predicate.isTagged(rule, "Cron") && rule.expression === "* * * * *" ? tooOften : undefined,
    },
    (schedules) =>
      Effect.gen(function* () {
        expect(
          yield* Effect.flip(schedules.create(input("a", everyMinute), userActor, command()))
        ).toEqual(tooOften);
        const made = yield* schedules.create(input("b"), userActor, command());

        expect(
          yield* Effect.flip(schedules.change(made.id, { rule: everyMinute }, userActor, command()))
        ).toEqual(tooOften);
        expect((yield* schedules.list({}, userActor)).schedules).toEqual([made]);
      })
  );
});

test("the test reader knows only its listed words", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const reader = yield* ScheduleTimeReader;

      const ask = (words: string) =>
        reader.read({ words, zone: "America/New_York", now: TEST_NOW });

      const unreadable = ScheduleTimeReading.cases.Unreadable.make({});

      expect(yield* ask("  Every Sunday at noon ")).toEqual(
        ScheduleTimeReading.cases.Read.make({
          rule: sundays,
          zone: "America/New_York",
          reading: "Sundays at 12:00",
          nextFiringAt: "2026-12-13T17:00:00.000Z",
        })
      );
      expect(yield* ask("whenever")).toEqual(unreadable);
      expect(yield* ask("constructor")).toEqual(unreadable);
    }).pipe(
      Effect.provide(
        scheduleTimeReaderTest({
          "every sunday at noon": { rule: sundays, reading: "Sundays at 12:00" },
        })
      )
    )
  ));

import { describe, expect, test } from "bun:test";
import {
  ScheduleRule,
  ScheduleTimeReading,
  ScheduleTooOften,
  type Timestamp,
} from "@polaris/protocol";
import { Effect, Option } from "effect";
import { readRule } from "./service.ts";
import { readWords } from "./words.ts";

const zone = "America/New_York";

// Thursday Dec 10 2026, 10:00 in New York.
const now: Timestamp = "2026-12-10T15:00:00.000Z";

const once = (at: Timestamp) => ScheduleRule.cases.Once.make({ at });

const cron = (expression: string) => ScheduleRule.cases.Cron.make({ expression });

const rule = (words: string): ScheduleRule | null => Option.getOrNull(readWords(words, zone, now));

describe("readWords", () => {
  test.each([
    ["In 1 hour", once("2026-12-10T16:00:00.000Z")],
    ["in an hour", once("2026-12-10T16:00:00.000Z")],
    ["in half an hour", once("2026-12-10T15:30:00.000Z")],
    ["in 10 minutes", once("2026-12-10T15:10:00.000Z")],
    ["in 2 days", once("2026-12-12T15:00:00.000Z")],
    ["Tomorrow 9:00", once("2026-12-11T14:00:00.000Z")],
    ["tomorrow at 9pm", once("2026-12-12T02:00:00.000Z")],
    ["today at 17:30", once("2026-12-10T22:30:00.000Z")],
    ["Weekdays 9:00", cron("0 9 * * 1-5")],
    ["every weekday at 8", cron("0 8 * * 1-5")],
    ["every sunday at noon", cron("0 12 * * 0")],
    ["Sundays at 12:00.", cron("0 12 * * 0")],
    ["every tues at 7:15 am", cron("15 7 * * 2")],
    ["daily at midnight", cron("0 0 * * *")],
    ["weekends at 10", cron("0 10 * * 0,6")],
    ["Weekly", cron("0 10 * * 4")],
    ["every 15 minutes", cron("*/15 * * * *")],
    ["hourly", cron("0 * * * *")],
    ["every 6 hours", cron("0 */6 * * *")],
  ])("%p reads without a model", (words, expected) => {
    expect(rule(words)).toEqual(expected);
  });

  test.each([
    "the first monday of every month",
    "on monday at 9",
    "monday at 9",
    "tomorrow",
    "every 7 minutes",
    "tomorrow at 25:00",
    "tomorrow at 13pm",
    "every blursday at 9",
    "next week sometime",
  ])("%p is left to the model", (words) => {
    expect(rule(words)).toBeNull();
  });
});

describe("readRule on the words' rule", () => {
  const ruleOf = (words: string) => Option.getOrThrow(readWords(words, zone, now));
  const read = (words: string) => Effect.runPromise(readRule(ruleOf(words), zone, now));

  const refusal = (words: string) =>
    Effect.runPromise(Effect.flip(readRule(ruleOf(words), zone, now)));

  test("a time earlier today is past: unreadable", async () => {
    expect(await read("today at 9:00")).toEqual(ScheduleTimeReading.cases.Unreadable.make({}));
  });

  test("every 2 minutes is under the floor", async () => {
    expect(await refusal("every 2 minutes")).toEqual(new ScheduleTooOften({ minimumMinutes: 5 }));
  });

  test("every 5 minutes is allowed", async () => {
    expect(await read("every 5 minutes")).toEqual(
      ScheduleTimeReading.cases.Read.make({
        rule: cron("*/5 * * * *"),
        zone,
        reading: "Every 5 minutes · next today at 10:05 · New York time",
        nextFiringAt: "2026-12-10T15:05:00.000Z",
      })
    );
  });
});

describe("tomorrow is the next calendar day in the zone, across an offset change", () => {
  test.each([
    // Mar 7 2026 23:30 EST; Mar 8 is 23 hours long.
    ["2026-03-08T04:30:00.000Z", "2026-03-08T13:00:00.000Z", "Tomorrow at 09:00 · New York time"],
    // Nov 1 2026 00:30 EDT; Nov 1 is 25 hours long.
    ["2026-11-01T04:30:00.000Z", "2026-11-02T14:00:00.000Z", "Tomorrow at 09:00 · New York time"],
  ])("from %p, tomorrow 9:00 is %p", async (from: Timestamp, at, reading) => {
    expect(Option.getOrNull(readWords("tomorrow 9:00", zone, from))).toEqual(once(at));
    expect(await Effect.runPromise(readRule(once(at), zone, from))).toMatchObject({ reading });
  });

  test("tomorrow at a time the spring-forward skips is left unread, not moved to 03:30", () => {
    expect(Option.getOrNull(readWords("tomorrow at 2:30", zone, "2026-03-07T15:00:00.000Z"))).toBe(
      null
    );
  });
});

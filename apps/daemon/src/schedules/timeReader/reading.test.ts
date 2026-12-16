import { describe, expect, test } from "bun:test";
import { ScheduleRule, type Timestamp } from "@polaris/protocol";
import { Cron } from "effect";
import { readingOf, zoneLabel } from "./reading.ts";
import { checkRule, firesTooOften } from "./rule.ts";

const zone = "America/New_York";

const now: Timestamp = "2026-12-10T15:00:00.000Z";

const cronReading = (expression: string) => {
  const rule = ScheduleRule.cases.Cron.make({ expression });
  const checked = checkRule(rule, zone, now);

  if (checked === "past" || checked === "too-often") throw new Error(`${expression} is ${checked}`);

  return readingOf(rule, zone, checked.next, now);
};

describe("readingOf", () => {
  test.each([
    ["0 12 * * 0", "Sundays at 12:00 · next Dec 13 · New York time"],
    ["0 9 * * 1-5", "Weekdays at 09:00 · next tomorrow · New York time"],
    ["30 18 * * *", "Every day at 18:30 · next today · New York time"],
    ["0 9,17 * * *", "Every day at 09:00 and 17:00 · next today at 17:00 · New York time"],
    ["0 10 * * 0,6", "Weekends at 10:00 · next Dec 12 · New York time"],
    ["0 9 * * 1,3,5", "Mondays, Wednesdays and Fridays at 09:00 · next tomorrow · New York time"],
    ["0 9 1 * *", "On the 1st of each month at 09:00 · next Jan 1, 2027 · New York time"],
    ["*/15 * * * *", "Every 15 minutes · next today at 10:15 · New York time"],
    ["*/30 * * * 1-5", "Every 30 minutes, weekdays · next today at 10:30 · New York time"],
    ["0 * * * *", "Every hour · next today at 11:00 · New York time"],
    ["0 */6 * * *", "Every 6 hours · next today at 12:00 · New York time"],
    ["0 9 1-7 6 1", "On the rule 0 9 1-7 6 1 · next Jun 1, 2027 at 09:00 · New York time"],
  ])("%p reads %p", (expression, expected) => {
    expect(cronReading(expression)).toBe(expected);
  });

  test("a one-off says the day and time, with no repeat", () => {
    const tomorrow = ScheduleRule.cases.Once.make({ at: "2026-12-11T14:00:00.000Z" });
    const later = ScheduleRule.cases.Once.make({ at: "2026-12-24T23:30:00.000Z" });

    expect(readingOf(tomorrow, zone, tomorrow.at, now)).toBe("Tomorrow at 09:00 · New York time");
    expect(readingOf(later, zone, later.at, now)).toBe("Dec 24 at 18:30 · New York time");
  });

  test.each([
    ["America/New_York", "New York time"],
    ["America/Argentina/Buenos_Aires", "Buenos Aires time"],
    ["UTC", "UTC"],
    ["Etc/GMT+5", "GMT+5"],
  ])("zone %p is %p", (name, label) => {
    expect(zoneLabel(name)).toBe(label);
  });
});

describe("the 5-minute floor", () => {
  test.each([
    ["*/4 * * * *", true],
    ["0,3 9 * * *", true],
    ["58 9,10 * * *", false],
    ["0,58 9,10 * * *", true],
    ["*/7 * * * *", true],
    ["*/5 * * * *", false],
    ["0 * * * *", false],
  ])("%p too often: %p", (expression, expected) => {
    expect(firesTooOften(Cron.parseUnsafe(expression))).toBe(expected);
  });

  test.each([
    ["America/New_York", "too-often"],
    ["UTC", "2026-12-11T01:00:00.000Z"],
  ])("0,59 1,3 * * * in %p: under the floor only across the offset change", (where, expected) => {
    const checked = checkRule(
      ScheduleRule.cases.Cron.make({ expression: "0,59 1,3 * * *" }),
      where,
      now
    );

    expect(checked === "too-often" || checked === "past" ? checked : checked.next).toBe(expected);
  });

  test("a cron that never matches has no next firing", () => {
    expect(checkRule(ScheduleRule.cases.Cron.make({ expression: "0 9 30 2 *" }), zone, now)).toBe(
      "past"
    );
  });
});

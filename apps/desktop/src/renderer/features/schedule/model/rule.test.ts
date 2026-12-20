import { ScheduleRule } from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { cronWords, dayWord, ruleWords } from "./rule.ts";

const NY = "America/New_York";

describe("cronWords", () => {
  test.each([
    ["0 9 * * 1-5", "Weekdays 9:00", "every weekday at 9:00", "Weekdays at 9:00"],
    ["0 12 * * 0", "Sundays 12:00", "every Sunday at 12:00", "Sundays at 12:00"],
    ["30 7 * * *", "Daily 7:30", "every day at 7:30", "Every day at 7:30"],
    ["0 9 * * 0,6", "Weekends 9:00", "on weekends at 9:00", "Weekends at 9:00"],
    [
      "0 18 * * 1,3",
      "Mon, Wed 18:00",
      "every Monday and Wednesday at 18:00",
      "Mondays and Wednesdays at 18:00",
    ],
    ["*/15 * * * *", "Every 15 min", "every 15 minutes", "Every 15 minutes"],
    ["5 * * * *", "Hourly at :05", "every hour at :05", "Every hour at :05"],
    [
      "0 9 1 * *",
      "Monthly 1st 9:00",
      "on the 1st of every month at 9:00",
      "The 1st of every month at 9:00",
    ],
  ])("%s reads as %s", (expression, label, phrase, reading) => {
    expect(cronWords(expression)).toEqual({ label, phrase, reading });
  });

  test("a shape with no words reads as the expression", () => {
    expect(cronWords("0 9 * 3 *").label).toBe("0 9 * 3 *");
  });
});

describe("dayWord", () => {
  test("tomorrow is the next calendar day in the zone, across the spring-forward night", () => {
    // 23:30 on Mar 7 in New York; 24 hours later is already Mar 9 there (DST began on Mar 8).
    const now = new Date("2026-03-08T04:30:00Z");

    expect(dayWord(new Date("2026-03-09T03:00:00Z"), NY, now)).toBe("tomorrow");
    expect(dayWord(new Date("2026-03-08T04:45:00Z"), NY, now)).toBe("today");
    expect(dayWord(new Date("2026-03-10T14:00:00Z"), NY, now)).toBe("Mar 10");
  });

  test("the day is the zone's, not this Mac's", () => {
    const now = new Date("2026-12-10T12:00:00Z");

    // 02:00 UTC on Dec 11 is still Dec 10 in New York.
    expect(dayWord(new Date("2026-12-11T02:00:00Z"), NY, now)).toBe("today");
    expect(dayWord(new Date("2026-12-11T02:00:00Z"), "Asia/Tokyo", now)).toBe("tomorrow");
  });
});

test("a one-off reads its wall-clock time in the Schedule's zone", () => {
  const rule = ScheduleRule.cases.Once.make({ at: "2026-12-11T14:00:00.000Z" });

  expect(ruleWords(rule, NY, new Date("2026-12-10T15:00:00Z"))).toEqual({
    label: "Tomorrow 9:00",
    phrase: "tomorrow at 9:00",
    reading: "Tomorrow at 9:00",
  });
});

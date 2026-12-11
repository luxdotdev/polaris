import { describe, expect, test } from "bun:test";
import { ScheduleRule } from "@polaris/protocol";
import { iso, missedOccurrences, nextFiring, ruleRefusal } from "./time.ts";

const cron = (expression: string) => ScheduleRule.cases.Cron.make({ expression });

const at = (timestamp: string) => Date.parse(timestamp);

const NEW_YORK = "America/New_York";

describe("next firing in the Schedule's zone", () => {
  test("9:00 every day stays 9:00 New York time across the spring change", () => {
    const daily = cron("0 9 * * *");
    // 7 March 2026 is EST (UTC-5); DST starts 8 March, so 9:00 is then UTC-4.
    const saturday = nextFiring(daily, NEW_YORK, at("2026-03-07T10:00:00Z"), null);
    const sunday = nextFiring(daily, NEW_YORK, saturday!, null);

    expect(iso(saturday!)).toBe("2026-03-07T14:00:00.000Z");
    expect(iso(sunday!)).toBe("2026-03-08T13:00:00.000Z");
  });

  test("and across the autumn change", () => {
    const daily = cron("0 9 * * *");
    // DST ends 1 November 2026: 9:00 is UTC-4 on 31 October and UTC-5 on 1 November.
    const saturday = nextFiring(daily, NEW_YORK, at("2026-10-31T10:00:00Z"), null);
    const sunday = nextFiring(daily, NEW_YORK, saturday!, null);

    expect(iso(saturday!)).toBe("2026-10-31T13:00:00.000Z");
    expect(iso(sunday!)).toBe("2026-11-01T14:00:00.000Z");
  });

  test("a repeat stops at its end", () => {
    const end = "2026-12-11T00:00:00.000Z";

    expect(nextFiring(cron("0 12 * * *"), "UTC", at("2026-12-10T13:00:00Z"), end)).toBeNull();
  });
});

describe("missed occurrences", () => {
  test("a Host asleep through three hourly times: the latest, with two collapsed into it", () => {
    const missed = missedOccurrences(
      cron("0 * * * *"),
      "UTC",
      at("2026-12-10T10:00:00Z"),
      at("2026-12-10T12:30:00Z"),
      null
    );

    expect(iso(missed.latest)).toBe("2026-12-10T12:00:00.000Z");
    expect(missed.earlier).toBe(2);
  });

  test("none after the end count", () => {
    const missed = missedOccurrences(
      cron("0 * * * *"),
      "UTC",
      at("2026-12-10T10:00:00Z"),
      at("2026-12-10T15:30:00Z"),
      "2026-12-10T11:30:00.000Z"
    );

    expect(iso(missed.latest)).toBe("2026-12-10T11:00:00.000Z");
    expect(missed.earlier).toBe(1);
  });
});

describe("rules refused", () => {
  const now = at("2026-12-10T15:00:00Z");

  const check = (rule: ScheduleRule, endsAt: string | null = null) =>
    ruleRefusal({ rule, zone: NEW_YORK, endsAt }, now);

  test("more often than every 5 minutes is too often, every 5 is not", () => {
    expect(check(cron("*/4 * * * *"))?._tag).toBe("ScheduleTooOften");
    expect(check(cron("0,3 9 * * *"))?._tag).toBe("ScheduleTooOften");
    expect(check(cron("*/5 * * * *"))).toBeNull();
  });

  test("a one-off in the past, a rule that never fires, or an end before the first time", () => {
    expect(check(ScheduleRule.cases.Once.make({ at: "2026-12-10T14:00:00Z" }))).toMatchObject({
      field: "at",
    });
    expect(check(cron("0 0 31 2 *"))).toMatchObject({ field: "cron" });
    expect(check(cron("0 9 * * 1"), "2026-12-11T00:00:00Z")).toMatchObject({ field: "end" });
  });
});

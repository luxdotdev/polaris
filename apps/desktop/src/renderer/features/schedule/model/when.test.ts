import { ScheduleRule } from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { presetWhen } from "./when.ts";

const NY = "America/New_York";

describe("presetWhen", () => {
  test("In 1 hour rounds up to the minute", () => {
    const when = presetWhen("In 1 hour", NY, new Date("2026-12-10T15:20:30Z"));

    expect(when?.nextFiringAt).toBe("2026-12-10T16:21:00.000Z");
  });

  test("Tomorrow 9:00 is 9:00 on the zone's next day, after the clocks change", () => {
    // 22:00 on Nov 1 in New York, the night DST ends; tomorrow's 9:00 is EST.
    const when = presetWhen("Tomorrow 9:00", NY, new Date("2026-11-02T03:00:00Z"));

    expect(when?.nextFiringAt).toBe("2026-11-02T14:00:00.000Z");
    expect(when?.reading).toBe("Tomorrow at 9:00 · New York time");
  });

  test("Weekly repeats on today's weekday in the zone", () => {
    // Sunday Dec 13 in New York (already Monday in UTC).
    const when = presetWhen("Weekly", NY, new Date("2026-12-14T01:00:00Z"));

    expect(when?.rule).toEqual(ScheduleRule.cases.Cron.make({ expression: "0 9 * * 0" }));
    expect(when?.reading).toBe("Sundays at 9:00 · next Dec 20 · New York time");
  });
});

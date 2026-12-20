import { describe, expect, test } from "bun:test";
import { ScheduleRule, ScheduleTarget, SessionId } from "@polaris/protocol";
import { fixtureSchedule } from "../../schedule/preview/fixtures.ts";
import { scheduledNotice } from "./scheduledTurns.ts";

// Thursday Dec 10, 12:00 in New York (the fixtures' zone).
const NOW = new Date("2026-12-10T17:00:00Z");

const SESSION = SessionId.make("ses-1");

const into = (n: number, sessionId: string, fields: Parameters<typeof fixtureSchedule>[1] = {}) =>
  fixtureSchedule(n, {
    target: ScheduleTarget.cases.OwnSession.make({ sessionId: SessionId.make(sessionId) }),
    ...fields,
  });

describe("a session's scheduled Turns", () => {
  test("lists the active ones into this session, soonest first, and says when the next is", () => {
    const today = into(1, SESSION, {
      rule: ScheduleRule.cases.Once.make({ at: "2026-12-10T20:00:00.000Z" }),
      nextFiringAt: "2026-12-10T20:00:00.000Z",
    });

    const weekdays = into(2, SESSION, { nextFiringAt: "2026-12-11T14:00:00.000Z" });

    const { entries, next } = scheduledNotice(
      [
        weekdays,
        today,
        into(3, SESSION, { state: "paused", pauseReason: "requested", nextFiringAt: null }),
        into(4, "ses-other"),
        fixtureSchedule(5),
      ],
      SESSION,
      NOW
    );

    expect(entries.map((e) => [e.label, e.message])).toEqual([
      ["Today 15:00", today.message],
      ["Weekdays 9:00", weekdays.message],
    ]);
    expect(next).toBe("next today at 15:00");
  });

  test("a session with none has no entries", () => {
    expect(scheduledNotice([fixtureSchedule(1)], SESSION, NOW).entries).toEqual([]);
  });
});

import { describe, expect, test } from "bun:test";
import { ScheduleFiringOutcome, ScheduleId, SessionId } from "@polaris/protocol";
import type { ScheduleAlert } from "../../../store/hostSchedules.ts";
import { fixtureSchedule } from "../preview/fixtures.ts";
import { alertCopy, whenLane } from "./alerts.ts";

// Thursday Dec 10, 15:00 in New York (the fixtures' zone).
const NOW = new Date("2026-12-10T20:00:00Z");

const DEC_13 = "2026-12-13T14:00:00.000Z";

const fired = (outcome: ScheduleFiringOutcome) => ({
  scheduledFor: DEC_13,
  at: DEC_13,
  manual: false,
  missed: 0,
  outcome,
});

describe("the Scheduled list's lane says why, without any toast", () => {
  test.each([
    ["paused by the user", { state: "paused", pauseReason: "requested" }, "paused"],
    [
      "paused after failures",
      { state: "paused", pauseReason: "failures" },
      "paused · 3 firings failed",
    ],
    [
      "paused for a gone session",
      { state: "paused", pauseReason: "target" },
      "paused · its session was archived",
    ],
    [
      "skipped past its grace",
      { lastFiring: fired(ScheduleFiringOutcome.cases.Skipped.make({ reason: "missed" })) },
      "skipped Dec 13 · host was off",
    ],
    [
      "refused for revoked authority",
      {
        lastFiring: fired(
          ScheduleFiringOutcome.cases.Failed.make({ reason: "revoked", detail: "" })
        ),
      },
      "refused Dec 13 · its grant was revoked",
    ],
    [
      "refused at the running limit",
      {
        lastFiring: fired(ScheduleFiringOutcome.cases.Failed.make({ reason: "limit", detail: "" })),
      },
      "refused Dec 13 · too many running",
    ],
    [
      "interrupted by a restart while sending",
      {
        lastFiring: fired(
          ScheduleFiringOutcome.cases.Failed.make({ reason: "interrupted", detail: "" })
        ),
      },
      "interrupted · the host restarted while sending it",
    ],
    [
      "skipped for overlap, which stays quiet",
      { lastFiring: fired(ScheduleFiringOutcome.cases.Skipped.make({ reason: "overlap" })) },
      "next Dec 14 at 9:00",
    ],
    [
      "fired fine",
      {
        lastFiring: fired(
          ScheduleFiringOutcome.cases.Fired.make({ sessionId: SessionId.make("s"), turnId: null })
        ),
      },
      "next Dec 14 at 9:00",
    ],
    [
      "paused by an agent",
      { state: "paused", pauseReason: "requested", nextFiringAt: null },
      "paused",
    ],
    [
      "paused by the user",
      { state: "paused", pauseReason: "user", nextFiringAt: null },
      "paused by you",
    ],
    ["done", { state: "done", nextFiringAt: null }, "done"],
  ] as const)("%s", (_name, fields, lane) => {
    expect(whenLane(fixtureSchedule(1, fields), NOW)).toBe(lane);
  });
});

describe("a Schedule alert's banner and toast", () => {
  const schedule = fixtureSchedule(1, { message: "Triage new issues" });
  const base = { id: "a", scheduleId: ScheduleId.make("sch-fixture-1"), at: DEC_13 };

  test.each([
    [
      { ...base, kind: "paused", reason: "failures" },
      "Schedule paused",
      "It couldn't start 3 times in a row. Resume it once that's fixed. “Triage new issues”",
    ],
    [
      { ...base, kind: "skipped", scheduledFor: DEC_13, missed: 1 },
      "Schedule skipped",
      "It was due Dec 13 at 9:00 while the host was off or asleep, past its grace period. “Triage new issues”",
    ],
    [
      { ...base, kind: "refused", reason: "revoked", scheduledFor: DEC_13 },
      "Schedule refused",
      "The agent that made it no longer has the authority it was made with. “Triage new issues”",
    ],
  ] satisfies ReadonlyArray<readonly [ScheduleAlert, string, string]>)(
    "%o reads as %s",
    (alert, title, body) => {
      expect(alertCopy(alert, schedule, "webapp", NOW)).toEqual({
        title,
        subtitle: "Weekdays 9:00 · webapp",
        body,
      });
    }
  );
});

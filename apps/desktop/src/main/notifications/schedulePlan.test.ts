import { describe, expect, test } from "bun:test";
import type { NeedsYouScheduleAlert, NeedsYouSummary } from "../../shared/needsYou.ts";
import { emptyScheduleState, planScheduleNotifications } from "./schedulePlan.ts";

const alert = (id: string, scheduleId = "sch-1"): NeedsYouScheduleAlert => ({
  hostKey: "studio",
  workspaceId: "webapp",
  scheduleId,
  id,
  title: "Schedule paused",
  subtitle: "Weekdays 9:00 · webapp",
  body: "It couldn't start 3 times in a row.",
});

const summary = (scheduleAlerts: ReadonlyArray<NeedsYouScheduleAlert>): NeedsYouSummary => ({
  count: 0,
  sessions: [],
  focused: null,
  scheduleAlerts,
});

/** Runs summaries in order; returns the alert ids each one shows. */
const shown = (
  summaries: ReadonlyArray<ReadonlyArray<NeedsYouScheduleAlert>>,
  windowFocused = false
) => {
  let state = emptyScheduleState;

  return summaries.map((alerts) => {
    const plan = planScheduleNotifications({ state, summary: summary(alerts), windowFocused });

    state = plan.state;

    return plan.show.map((n) => n.alert.id);
  });
};

describe("Schedule banners", () => {
  test("the first summary is history: nothing shows; a new alert after it shows once", () => {
    expect(shown([[alert("a")], [alert("a"), alert("b")], [alert("a"), alert("b")]])).toEqual([
      [],
      ["b"],
      [],
    ]);
  });

  test("nothing shows while the window is focused, where the toast says it", () => {
    expect(shown([[], [alert("a")]], true)).toEqual([[], []]);
  });

  test("two Schedules' alerts get their own banners", () => {
    const { state } = planScheduleNotifications({
      state: emptyScheduleState,
      summary: summary([]),
      windowFocused: false,
    });

    const { show } = planScheduleNotifications({
      state,
      summary: summary([alert("a", "sch-1"), alert("b", "sch-2")]),
      windowFocused: false,
    });

    expect(new Set(show.map((n) => n.key)).size).toBe(2);
  });
});

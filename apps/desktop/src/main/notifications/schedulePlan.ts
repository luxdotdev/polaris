/**
 * Which Schedule alerts (ENG-1512, ADR 0145) get a native banner: each once by id, none from the
 * first summary (history), and none while the window is focused, where the app's toast says it.
 */
import type { NeedsYouScheduleAlert, NeedsYouSummary } from "../../shared/needsYou.ts";

export interface ScheduleNotifyState {
  /** Alert ids seen; null until the first summary. */
  readonly seen: ReadonlySet<string> | null;
}

export const emptyScheduleState: ScheduleNotifyState = { seen: null };

export interface ScheduleNotification {
  /** Its own key space: one banner per Schedule, the newest replacing the last. */
  readonly key: string;
  readonly alert: NeedsYouScheduleAlert;
}

export const scheduleKey = (alert: Pick<NeedsYouScheduleAlert, "hostKey" | "scheduleId">) =>
  `schedule\u0000${alert.hostKey}\u0000${alert.scheduleId}`;

export interface SchedulePlan {
  readonly show: ReadonlyArray<ScheduleNotification>;
  readonly state: ScheduleNotifyState;
}

export const planScheduleNotifications = ({
  state,
  summary,
  windowFocused,
}: {
  readonly state: ScheduleNotifyState;
  readonly summary: NeedsYouSummary;
  readonly windowFocused: boolean;
}): SchedulePlan => {
  const all = summary.scheduleAlerts ?? [];
  const fresh = state.seen === null ? [] : all.filter((a) => !state.seen?.has(a.id));
  // Only what the summary still lists is kept, so the set stays as small as it is.
  const seen = new Set(all.map((a) => a.id));

  return {
    show: windowFocused ? [] : fresh.map((alert) => ({ key: scheduleKey(alert), alert })),
    state: { seen },
  };
};

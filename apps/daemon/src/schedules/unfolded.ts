/** One entry per Schedule event for the store's exhaustive maps, until D1's fold replaces them. */
import { SCHEDULE_EVENT_TAGS } from "@polaris/protocol";

type ScheduleEventTag = (typeof SCHEDULE_EVENT_TAGS)[number];

export const unfoldedSchedules = <A>(handler: A) => {
  const entries = SCHEDULE_EVENT_TAGS.map((tag) => [tag, handler] as const);

  // SAFETY: `entries` has exactly one pair per tag of SCHEDULE_EVENT_TAGS.
  return Object.fromEntries(entries) as Record<ScheduleEventTag, A>;
};

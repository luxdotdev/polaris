/** One entry per Schedule event, for the store's exhaustive maps over `DomainEvent`. */
import { type DomainEvent, SCHEDULE_EVENT_TAGS } from "@polaris/protocol";

export type ScheduleEventTag = (typeof SCHEDULE_EVENT_TAGS)[number];

export type ScheduleEvent = Extract<DomainEvent, { readonly _tag: ScheduleEventTag }>;

const TAGS: ReadonlySet<string> = new Set(SCHEDULE_EVENT_TAGS);

export const isScheduleEvent = (event: DomainEvent): event is ScheduleEvent => TAGS.has(event._tag);

export const eachScheduleEvent = <A>(handler: A) => {
  const entries = SCHEDULE_EVENT_TAGS.map((tag) => [tag, handler] as const);

  // SAFETY: `entries` has exactly one pair per tag of SCHEDULE_EVENT_TAGS.
  return Object.fromEntries(entries) as Record<ScheduleEventTag, A>;
};

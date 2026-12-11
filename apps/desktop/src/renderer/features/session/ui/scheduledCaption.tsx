/**
 * A prompt a Schedule sent, captioned "Scheduled for 15:00" above its bubble (DESIGN.md, New
 * schedule: Scheduled Turns). Read from the Turn's own actor, so history and reconnects keep it.
 */
import type { Actor } from "@polaris/protocol";
import { AlarmClockIcon } from "@polaris/ui";
import { Predicate } from "effect";
import { clockIn, dayWord } from "../../schedule/model/rule.ts";

/** "Scheduled for 15:00"; a firing that ran on a later day names its day: "Scheduled for Dec 13 at 15:00". */
export const scheduledCaption = (scheduledFor: string, startedAt: string, zone: string) => {
  const due = new Date(scheduledFor);
  const day = dayWord(due, zone, new Date(startedAt));
  const time = clockIn(due, zone);

  return day === "today" ? `Scheduled for ${time}` : `Scheduled for ${day} at ${time}`;
};

/** This Mac's zone: the caption reads in the viewer's wall clock, as the Turn's time does. */
const viewerZone = () => Temporal.Now.timeZoneId();

export const ScheduledCaption = ({
  actor,
  startedAt,
}: {
  readonly actor: Actor | null | undefined;
  readonly startedAt: string;
}) =>
  actor != null && Predicate.isTagged(actor, "Schedule") ? (
    <div
      className="text-caption text-text-subtle flex items-center gap-1.5"
      data-testid="scheduled-caption"
    >
      <AlarmClockIcon size={12} aria-hidden className="shrink-0" />
      {scheduledCaption(actor.scheduledFor, startedAt, viewerZone())}
    </div>
  ) : null;

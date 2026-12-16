/** The clock and rule on the second line of a session a Schedule started (Paper SC2's sidebar). */
import type { Schedule } from "@polaris/protocol";
import { AlarmClockIcon } from "@polaris/ui";
import { Predicate } from "effect";
import type { ReactNode } from "react";
import { useShellActions } from "../../../shell/hooks.ts";
import { useNow } from "../../../shell/useNow.ts";
import type { SessionData } from "../../../store/plain.ts";
import { setEditing } from "../data/editing.ts";
import { startedBySchedule, useSchedules } from "../data/feed.ts";
import { ruleWords } from "../model/rule.ts";

/** Opens the New schedule page with `schedule` loaded for editing. */
export const useOpenSchedule = () => {
  const { openSchedules } = useShellActions();

  return (hostKey: string, schedule: Schedule) => {
    setEditing(hostKey, schedule.workspaceId, schedule.id);
    openSchedules(hostKey, schedule.workspaceId);
  };
};

export interface ScheduleLineProps {
  readonly hostKey: string;
  readonly starter: SessionData["starter"];
  /** The row's own second line, after the rule. */
  readonly children: ReactNode;
}

const Started = ({ hostKey, starter, children }: ScheduleLineProps) => {
  const schedule = startedBySchedule(useSchedules(hostKey), starter);
  const open = useOpenSchedule();
  // "Today 15:00" turns to "Tomorrow…" and back as the day passes, so the rule reads the live clock.
  const now = new Date(useNow());

  const clock = (
    <AlarmClockIcon size={11} strokeWidth={1.7} className="text-text-subtle shrink-0" />
  );

  if (schedule === null) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {clock}
        <span className="truncate">{children}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" data-testid="row-schedule">
      {clock}
      {/* Out of the tab order: the row is the button, and its menu has "Open its schedule". */}
      <span
        role="link"
        tabIndex={-1}
        className="shrink-0 cursor-pointer hover:underline"
        title="Open its schedule"
        onClick={(event) => {
          event.stopPropagation();
          open(hostKey, schedule);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.stopPropagation();
          open(hostKey, schedule);
        }}
      >
        {ruleWords(schedule.rule, schedule.zone, now).label}
      </span>
      <span aria-hidden>·</span>
      <span className="truncate">{children}</span>
    </span>
  );
};

/** The row's second line, led by the clock and rule when a Schedule started the session. */
export const ScheduleLine = (props: ScheduleLineProps) =>
  Predicate.isTagged(props.starter, "Schedule") ? <Started {...props} /> : props.children;

/** A one-line row's title, led by the 11px clock when a Schedule started the session. */
export const ScheduleTitle = ({
  starter,
  shown = true,
  children,
}: {
  readonly starter: SessionData["starter"];
  /** False where the row's second line already carries the clock. */
  readonly shown?: boolean;
  readonly children: ReactNode;
}) =>
  shown && Predicate.isTagged(starter, "Schedule") ? (
    <span className="inline-flex min-w-0 items-center gap-1.5" data-testid="row-schedule-clock">
      <AlarmClockIcon
        size={11}
        strokeWidth={1.7}
        aria-label="Started by a schedule"
        className="text-text-subtle shrink-0"
      />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  ) : (
    children
  );

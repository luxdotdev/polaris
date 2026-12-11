/**
 * The notice strip's Scheduled row (Paper "Polaris — Schedules", SC1 state 04): "2 scheduled ·
 * next today at 15:00", and under it, when expanded, one row each with a cancel. It follows the
 * queued follow-ups' pattern; the session composer has no clock of its own.
 */
import { AlarmClockIcon, CloseIcon } from "@polaris/ui";
import type { ReactNode } from "react";
import type { ScheduledTurn } from "../model/scheduledTurns.ts";

export const ScheduledRow = ({
  entries,
  next,
  className,
  more,
}: {
  readonly entries: ReadonlyArray<ScheduledTurn>;
  readonly next: string;
  readonly className: string;
  readonly more: ReactNode;
}) => (
  <div className={className} data-testid="notice-scheduled">
    <AlarmClockIcon size={12} className="text-text-subtle shrink-0" aria-hidden />
    <span className="text-body text-text-strong tabular shrink-0 font-medium">
      {entries.length} scheduled
    </span>
    <span className="text-caption text-text-subtle tabular min-w-0 truncate">· {next}</span>
    <span className="flex-1" />
    {more}
  </div>
);

export const ScheduledList = ({
  entries,
  onCancel,
}: {
  readonly entries: ReadonlyArray<ScheduledTurn>;
  readonly onCancel: (id: ScheduledTurn["id"]) => void;
}) => (
  <ol className="flex flex-col gap-1.5 px-2.5 pb-2.5" data-testid="scheduled-turns">
    {entries.map((entry) => (
      <li
        key={entry.id}
        className="bg-well gap-row-x flex h-[30px] items-center rounded-[10px] pr-1 pl-3"
      >
        <span className="text-caption text-text-subtle tabular w-[104px] shrink-0 truncate font-mono">
          {entry.label}
        </span>
        <span className="text-body text-text-default min-w-0 flex-1 truncate" title={entry.message}>
          {entry.message}
        </span>
        <button
          type="button"
          aria-label={`Cancel the schedule “${entry.label}”`}
          title="Cancel this schedule"
          onClick={() => onCancel(entry.id)}
          className="text-text-subtle hover:text-text-default hover:bg-fill-hover grid size-6 shrink-0 cursor-default place-items-center rounded-full"
        >
          <CloseIcon size={10} />
        </button>
      </li>
    ))}
  </ol>
);

/**
 * "Scheduled in <workspace>" (DESIGN.md, New schedule; Paper SC2): the Workspace's Schedules
 * under the Harness cards, only when there are any. A row loads into the composer for editing;
 * its menu runs it now, pauses or resumes it, or deletes it.
 */
import type { Schedule } from "@polaris/protocol";
import {
  cn,
  DotsIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@polaris/ui";
import { ruleWords, whenWords } from "../model/rule.ts";

export interface ScheduledListProps {
  readonly workspaceName: string;
  readonly schedules: ReadonlyArray<Schedule>;
  /** The row loaded into the composer, if any. */
  readonly editing: Schedule["id"] | null;
  readonly now: Date;
  readonly onEdit: (schedule: Schedule) => void;
  readonly onRunNow: (schedule: Schedule) => void;
  readonly onPause: (schedule: Schedule) => void;
  readonly onResume: (schedule: Schedule) => void;
  readonly onDelete: (schedule: Schedule) => void;
}

/** "next tomorrow at 9:00", "paused", "done". */
export const whenLane = (schedule: Schedule, now: Date) => {
  if (schedule.state === "paused") return "paused";

  if (schedule.state === "done" || schedule.nextFiringAt === null) return "done";

  return `next ${whenWords(new Date(schedule.nextFiringAt), schedule.zone, now)}`;
};

const Row = ({
  schedule,
  editing,
  now,
  ...actions
}: Omit<ScheduledListProps, "workspaceName" | "schedules"> & { readonly schedule: Schedule }) => {
  const quiet = schedule.state !== "active";
  const tone = quiet ? "text-text-subtle" : "text-text-default";

  return (
    <li
      data-testid="schedule-row"
      data-state={schedule.state}
      className={cn(
        "bg-surface-sunken/85 flex h-11 items-center rounded-[10px] pr-1.5",
        editing === schedule.id && "border-hairline bg-row-selected border"
      )}
    >
      <button
        type="button"
        aria-current={editing === schedule.id}
        title="Edit this schedule"
        className="flex h-full min-w-0 flex-1 cursor-default items-center gap-3 rounded-[10px] pl-3.5 text-left"
        onClick={() => actions.onEdit(schedule)}
      >
        <span className={cn("text-code-inline w-[130px] shrink-0 truncate font-mono", tone)}>
          {ruleWords(schedule.rule, schedule.zone, now).label}
        </span>
        <span className={cn("text-body min-w-0 flex-1 truncate", tone)}>{schedule.message}</span>
        <span className="text-caption text-text-subtle w-[150px] shrink-0 truncate text-right">
          {whenLane(schedule, now)}
        </span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Schedule actions"
          className="text-text-subtle hover:bg-fill-hover hover:text-text-default ml-3 grid size-7 shrink-0 cursor-default place-items-center rounded-full"
        >
          <DotsIcon size={12} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => actions.onRunNow(schedule)}>Run now</DropdownMenuItem>
          {schedule.state === "paused" ? (
            <DropdownMenuItem onSelect={() => actions.onResume(schedule)}>Resume</DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              disabled={schedule.state === "done"}
              onSelect={() => actions.onPause(schedule)}
            >
              Pause
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onSelect={() => actions.onDelete(schedule)}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
};

export const ScheduledList = ({ workspaceName, schedules, ...row }: ScheduledListProps) =>
  schedules.length === 0 ? null : (
    <section
      className="flex flex-col gap-1 pt-[26px]"
      aria-label={`Scheduled in ${workspaceName}`}
      data-testid="scheduled-list"
    >
      <h2 className="flex h-7 items-center gap-2 px-1.5">
        <span className="text-caption text-text-subtle font-medium">
          Scheduled in {workspaceName}
        </span>
        <span className="text-micro text-text-faint font-mono">{schedules.length}</span>
      </h2>
      <ul className="flex flex-col gap-1">
        {schedules.map((schedule) => (
          <Row key={schedule.id} schedule={schedule} {...row} />
        ))}
      </ul>
    </section>
  );

/**
 * "Scheduled in <workspace>" (DESIGN.md, New schedule; Paper SC2): the Workspace's Schedules
 * under the Harness cards, only when there are any, on one sunken panel so the scene stays
 * behind it. A row loads into the composer for editing; its menu runs it now, pauses or resumes
 * it, or deletes it after an in-place confirmation. A paused row says why and offers Resume.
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
  SettingsButton,
} from "@polaris/ui";
import { useState } from "react";
import { whenLane } from "../model/alerts.ts";
import { ruleWords } from "../model/rule.ts";

export { whenLane } from "../model/alerts.ts";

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

type RowProps = Omit<ScheduledListProps, "workspaceName" | "schedules"> & {
  readonly schedule: Schedule;
  readonly onConfirm: () => void;
};

/** In place of the row, never a modal (DESIGN.md: Remove workspace…, Remove host…). */
const DeleteConfirm = ({
  label,
  onCancel,
  onDelete,
}: {
  readonly label: string;
  readonly onCancel: () => void;
  readonly onDelete: () => void;
}) => (
  <li
    role="alertdialog"
    aria-label={`Delete the schedule “${label}”?`}
    data-testid="schedule-delete-confirm"
    className="flex min-h-11 items-center gap-3 rounded-[10px] bg-[light-dark(#d23b300a,#f0645a0f)] py-1.5 pr-1.5 pl-3.5"
  >
    <div className="flex min-w-0 flex-1 flex-col">
      <span className="text-body text-text-strong truncate font-medium">Delete “{label}”?</span>
      <span className="text-caption text-text-subtle truncate">
        It won't run again. Sessions it already started stay.
      </span>
    </div>
    <SettingsButton variant="ghost" autoFocus onClick={onCancel}>
      Cancel
    </SettingsButton>
    <SettingsButton variant="danger" onClick={onDelete}>
      Delete schedule
    </SettingsButton>
  </li>
);

const RowMenu = ({ schedule, onConfirm, ...actions }: RowProps) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      aria-label="Schedule actions"
      className="text-text-subtle hover:bg-fill-hover hover:text-text-default grid size-7 shrink-0 cursor-default place-items-center rounded-full"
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
      <DropdownMenuItem destructive needsInput onSelect={onConfirm}>
        Delete…
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
);

const Row = (props: RowProps) => {
  const { schedule, editing, now } = props;
  const quiet = schedule.state !== "active";
  const tone = quiet ? "text-text-subtle" : "text-text-default";
  const paused = schedule.state === "paused";

  return (
    <li
      data-testid="schedule-row"
      data-state={schedule.state}
      className={cn(
        "hover:bg-fill-hover flex h-11 items-center gap-1 rounded-[10px] pr-1.5",
        editing === schedule.id && "bg-row-selected hover:bg-row-selected"
      )}
    >
      <button
        type="button"
        aria-current={editing === schedule.id}
        title="Edit this schedule"
        className="flex h-full min-w-0 flex-1 cursor-default items-center gap-3 rounded-[10px] pl-3.5 text-left"
        onClick={() => props.onEdit(schedule)}
      >
        <span className={cn("text-code-inline w-[130px] shrink-0 truncate font-mono", tone)}>
          {ruleWords(schedule.rule, schedule.zone, now).label}
        </span>
        <span className={cn("text-body min-w-0 flex-1 truncate", tone)}>{schedule.message}</span>
        <span
          className="text-caption text-text-subtle w-[190px] shrink-0 truncate text-right"
          data-testid="schedule-lane"
        >
          {whenLane(schedule, now)}
        </span>
      </button>
      {paused ? (
        <SettingsButton variant="quiet" onClick={() => props.onResume(schedule)}>
          Resume
        </SettingsButton>
      ) : null}
      <RowMenu {...props} />
    </li>
  );
};

export const ScheduledList = ({ workspaceName, schedules, ...row }: ScheduledListProps) => {
  const [confirming, setConfirming] = useState<Schedule["id"] | null>(null);

  return schedules.length === 0 ? null : (
    <section
      className="rounded-card border-hairline bg-surface-sunken mt-[26px] flex flex-col gap-0.5 border p-1.5"
      aria-label={`Scheduled in ${workspaceName}`}
      data-testid="scheduled-list"
    >
      <h2 className="flex h-7 items-center gap-2 px-2">
        <span className="text-caption text-text-subtle font-medium">
          Scheduled in {workspaceName}
        </span>
        <span className="text-micro text-text-faint font-mono">{schedules.length}</span>
      </h2>
      <ul className="flex flex-col gap-0.5">
        {schedules.map((schedule) =>
          confirming === schedule.id ? (
            <DeleteConfirm
              key={schedule.id}
              label={ruleWords(schedule.rule, schedule.zone, row.now).label}
              onCancel={() => setConfirming(null)}
              onDelete={() => {
                setConfirming(null);
                row.onDelete(schedule);
              }}
            />
          ) : (
            <Row
              key={schedule.id}
              schedule={schedule}
              {...row}
              onConfirm={() => setConfirming(schedule.id)}
            />
          )
        )}
      </ul>
    </section>
  );
};

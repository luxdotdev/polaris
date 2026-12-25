/**
 * "Scheduled in <workspace>" (DESIGN.md, New schedule; Paper SC2): the Workspace's Schedules
 * under the Harness cards, only when there are any, on one sunken panel so the scene stays
 * behind it. A row loads into the composer for editing, or opens the session an agent's Schedule
 * sends its Turns into; its menu runs it now, pauses or resumes it, or deletes it after an in-place
 * confirmation. A paused row says why and offers Resume; one the user didn't pause also offers
 * Keep paused, the user's own pause, which an agent can't resume.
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
import { Predicate } from "effect";
import { useState } from "react";
import { whenLane } from "../model/alerts.ts";
import { ruleWords } from "../model/rule.ts";
import { DeleteConfirm } from "./DeleteConfirm.tsx";

export { whenLane } from "../model/alerts.ts";

export interface ScheduledListProps {
  readonly workspaceName: string;
  readonly schedules: ReadonlyArray<Schedule>;
  /** The row loaded into the composer, if any. */
  readonly editing: Schedule["id"] | null;
  readonly now: Date;
  readonly onEdit: (schedule: Schedule) => void;
  /** An agent's Schedule into its own session isn't edited here; its row opens that session. */
  readonly onOpenSession: (schedule: Schedule) => void;
  /** The title of the session an agent's Schedule sends its Turns into. */
  readonly sessionTitle: (schedule: Schedule) => string;
  readonly onRunNow: (schedule: Schedule) => void;
  readonly onPause: (schedule: Schedule) => void;
  readonly onResume: (schedule: Schedule) => void;
  readonly onDelete: (schedule: Schedule) => void;
}

type RowProps = Omit<ScheduledListProps, "workspaceName" | "schedules"> & {
  readonly schedule: Schedule;
  readonly onConfirm: () => void;
};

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
        <>
          <DropdownMenuItem onSelect={() => actions.onResume(schedule)}>Resume</DropdownMenuItem>
          {schedule.pauseReason === "user" ? null : (
            <DropdownMenuItem onSelect={() => actions.onPause(schedule)}>
              Keep paused
            </DropdownMenuItem>
          )}
        </>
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

/** A row's height follows the density's row: 44px in Calm, 40 in Balanced, 36 in Compact. */
const ROW_H = "h-[calc(var(--spacing-row)+12px)]";

const Row = (props: RowProps) => {
  const { schedule, editing, now } = props;
  const quiet = schedule.state !== "active";
  const tone = quiet ? "text-text-subtle" : "text-text-default";
  const paused = schedule.state === "paused";
  const own = Predicate.isTagged(schedule.target, "OwnSession");
  const lane = whenLane(schedule, now);

  return (
    <li
      data-testid="schedule-row"
      data-state={schedule.state}
      className={cn(
        "hover:bg-fill-hover flex items-center gap-1 rounded-[10px] pr-1.5",
        ROW_H,
        editing === schedule.id && "bg-row-selected hover:bg-row-selected"
      )}
    >
      <button
        type="button"
        aria-current={editing === schedule.id}
        title={own ? "Open its session" : "Edit this schedule"}
        className="flex h-full min-w-0 flex-1 cursor-default items-center gap-3 rounded-[10px] pl-3.5 text-left"
        onClick={() => (own ? props.onOpenSession(schedule) : props.onEdit(schedule))}
      >
        <span className={cn("text-code-inline w-[130px] shrink-0 truncate font-mono", tone)}>
          {ruleWords(schedule.rule, schedule.zone, now).label}
        </span>
        <span className={cn("text-body min-w-0 flex-1 truncate", tone)}>{schedule.message}</span>
        {own ? (
          <span
            className="text-caption text-text-subtle max-w-[80px] shrink-0 truncate"
            data-testid="schedule-into"
            title={`into ${props.sessionTitle(schedule)}`}
          >
            into {props.sessionTitle(schedule)}
          </span>
        ) : null}
      </button>
      {/* Sized to its words up to 220px; Resume sits in the same slot, so the message keeps its room. */}
      <span className="flex max-w-[220px] shrink-0 items-center gap-1.5">
        <span
          className="text-caption text-text-subtle min-w-0 truncate text-right"
          data-testid="schedule-lane"
          title={lane}
        >
          {lane}
        </span>
        {paused ? (
          <SettingsButton variant="quiet" onClick={() => props.onResume(schedule)}>
            Resume
          </SettingsButton>
        ) : null}
      </span>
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

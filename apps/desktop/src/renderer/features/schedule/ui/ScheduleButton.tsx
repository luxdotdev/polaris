/** The sidebar header's clock, left of "+" wherever "+" shows (Paper SC2): the New schedule page. */
import type { WorkspaceId } from "@polaris/protocol";
import { AlarmClockIcon, IconButton } from "@polaris/ui";
import { Stage, stageOf } from "../../../routes/stage.ts";
import { useApp, useSelection, useShellActions } from "../../../shell/hooks.ts";
import { hasCapability } from "../../session/hooks.ts";
import { setEditing } from "../data/editing.ts";
import { SCHEDULES } from "../data/feed.ts";

export interface ScheduleButtonProps {
  readonly hostKey: string;
  /** Null outside a Workspace: the page opens in the Host's first Workspace, or its home. */
  readonly workspaceId: WorkspaceId | null;
}

/** Shown only where the Host's Daemon has Schedules; pressed while their page is open. */
export const ScheduleButton = ({ hostKey, workspaceId }: ScheduleButtonProps) => {
  const stage = stageOf(useSelection());
  const { openSchedules, closeNewSession } = useShellActions();

  const host = useApp((s) => s.hosts.find((h) => h.key === hostKey));
  const able = hasCapability(host, SCHEDULES);
  // Unknown until the Host connects: hold the slot, so "+" doesn't shift when it does.
  const unknown = (host?.status.capabilities ?? []).length === 0;

  if (!able)
    return unknown ? (
      <span aria-hidden className="size-7 shrink-0" data-testid="schedules-slot" />
    ) : null;
  // Pressed only while the page is on stage, not under Settings or another mode.
  const open = Stage.$is("NewSchedule")(stage);

  return (
    <IconButton
      label="Schedules"
      data-testid="schedules-open"
      aria-pressed={open}
      className="aria-pressed:bg-fill-selected aria-pressed:text-text-strong"
      icon={<AlarmClockIcon />}
      onClick={() => {
        if (open) return closeNewSession();

        if (workspaceId !== null) setEditing(hostKey, workspaceId, null);
        openSchedules(hostKey, workspaceId);
      }}
    />
  );
};

/** The sidebar Workspace header's clock, left of "+" (Paper SC2): opens the New schedule page. */
import type { WorkspaceId } from "@polaris/protocol";
import { AlarmClockIcon, IconButton } from "@polaris/ui";
import { useApp, useSelection, useShellActions } from "../../../shell/hooks.ts";
import { hasCapability } from "../../session/hooks.ts";
import { setEditing } from "../data/editing.ts";
import { SCHEDULES } from "../data/feed.ts";

export interface ScheduleButtonProps {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
}

/** Shown only where the Host's Daemon has Schedules; pressed while their page is open. */
export const ScheduleButton = ({ hostKey, workspaceId }: ScheduleButtonProps) => {
  const { pane } = useSelection();
  const { openSchedules, closeNewSession } = useShellActions();

  const able = useApp((s) =>
    hasCapability(
      s.hosts.find((h) => h.key === hostKey),
      SCHEDULES
    )
  );

  if (!able) return null;
  const open = pane === "new-schedule";

  return (
    <IconButton
      label="Schedules"
      data-testid="schedules-open"
      aria-pressed={open}
      className="aria-pressed:bg-fill-selected aria-pressed:text-text-strong"
      icon={<AlarmClockIcon />}
      onClick={() => {
        if (open) return closeNewSession();
        setEditing(hostKey, workspaceId, null);
        openSchedules(hostKey, workspaceId);
      }}
    />
  );
};

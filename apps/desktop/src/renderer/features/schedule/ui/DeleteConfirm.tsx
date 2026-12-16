/**
 * Deleting a repeating Schedule asks in place of its row, never in a modal (DESIGN.md: Remove
 * workspace…, Remove host…): the Scheduled list and the notice strip's scheduled Turns share it.
 */
import { cn, SettingsButton } from "@polaris/ui";

export interface DeleteConfirmProps {
  /** The rule, as the row shows it: "Weekdays 9:00". */
  readonly label: string;
  readonly onCancel: () => void;
  readonly onDelete: () => void;
  /** What deleting means; a new session's Schedule by default. */
  readonly consequence?: string | undefined;
  readonly className?: string | undefined;
}

export const DeleteConfirm = ({
  label,
  onCancel,
  onDelete,
  consequence = "It won't run again. Sessions it already started stay.",
  className,
}: DeleteConfirmProps) => (
  <li
    role="alertdialog"
    aria-label={`Delete the schedule “${label}”?`}
    data-testid="schedule-delete-confirm"
    className={cn(
      "bg-danger-wash flex min-h-[calc(var(--spacing-row)+12px)] items-center gap-3 rounded-[10px] py-1.5 pr-1.5 pl-3.5",
      className
    )}
  >
    <div className="flex min-w-0 flex-1 flex-col">
      <span className="text-body text-text-strong truncate font-medium">Delete “{label}”?</span>
      <span className="text-caption text-text-subtle truncate">{consequence}</span>
    </div>
    <SettingsButton variant="ghost" autoFocus onClick={onCancel}>
      Cancel
    </SettingsButton>
    <SettingsButton variant="danger" onClick={onDelete}>
      Delete schedule
    </SettingsButton>
  </li>
);

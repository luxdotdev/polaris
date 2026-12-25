/**
 * The preview pane's contents for the focused row (ENG-1360): a session and its request answered
 * in place, the Lead preview, one Task's Claim with Approve / Send back / Open in Review, or
 * what a Review, Turn, file or Worktree row stands for.
 */
import type { MissionItem, NeedsYouWorker } from "../model/types.ts";
import { DesktopOnlyPreviewPane } from "./preview/desktopOnly.tsx";
import { LeadPreviewPane } from "./preview/lead.tsx";
import { PlacePreviewPane } from "./preview/place.tsx";
import { SessionPreviewPane } from "./preview/session.tsx";
import { TaskPreviewPane, type TaskTarget } from "./preview/task.tsx";

export { runPreviewPrimary, usePreviewShown } from "./preview/keys.ts";

export type { TaskTarget } from "./preview/task.tsx";

export interface PreviewProps {
  readonly item: MissionItem | null;
  /** A needs-you worker row nested under its Lead: its Task, not the Lead. */
  readonly worker?: NeedsYouWorker | null;
  /** The drill-in's focused Task (P); wins over `item`. */
  readonly task?: TaskTarget | null;
  /** Tab into the focused Lead (P); without it, Tasks opens the Lead's Tasks tab. */
  readonly onDrillIn?: () => void;
  /** Closes Mission Control after an action that leaves it. */
  readonly onClose: () => void;
}

const targetOf = (props: PreviewProps): TaskTarget | null => {
  if (props.task != null) return props.task;
  const { item, worker } = props;

  if (item?.kind !== "lead" || worker == null) return null;

  return { hostKey: item.hostKey, constellationId: item.constellationId, taskId: worker.taskId };
};

export const Preview = (props: PreviewProps) => {
  const { item, onClose } = props;
  const task = targetOf(props);

  if (task !== null) return <TaskPreviewPane target={task} onClose={onClose} />;

  if (item?.kind === "lead") {
    return (
      <LeadPreviewPane
        key={item.id}
        item={item}
        onClose={onClose}
        {...(props.onDrillIn === undefined ? {} : { onDrillIn: props.onDrillIn })}
      />
    );
  }

  if (item?.kind === "desktop-only") return <DesktopOnlyPreviewPane item={item} />;

  if (item?.kind === "session")
    return <SessionPreviewPane key={item.id} item={item} onClose={onClose} />;

  if (
    item?.kind === "review" ||
    item?.kind === "worktree" ||
    item?.kind === "turn" ||
    item?.kind === "changed-file"
  )
    return <PlacePreviewPane item={item} />;

  return null;
};

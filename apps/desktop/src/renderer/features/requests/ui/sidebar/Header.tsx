/** The sidebar's header, as every view's: the Workspace, then its Host and the checkout's branch. */
import { useApp } from "../../../../shell/hooks.ts";
import { WhereCaption, WorkspaceHeader } from "../../../../shell/sidebar/WorkspaceHeader.tsx";
import type { RequestsSlotProps } from "../slots.ts";

const useBranch = ({ at }: RequestsSlotProps): string | null =>
  useApp((s) => {
    const model = s.hostModels[at.hostKey];
    const worktree = model?.sessions.get(at.sessionId)?.session.worktreeId;

    if (worktree === undefined || worktree === null) return null;

    return model?.worktrees.get(worktree)?.branch ?? null;
  });

export const Header = (props: RequestsSlotProps) => {
  const name = useApp((s) => s.hostModels[props.hostKey]?.workspaces.get(props.workspaceId)?.name);
  const host = useApp((s) => s.hosts.find((h) => h.key === props.hostKey));
  const branch = useBranch(props);

  return (
    <WorkspaceHeader
      name={name ?? ""}
      where={<WhereCaption host={host?.label} state={host?.status.state} branch={branch} />}
    />
  );
};

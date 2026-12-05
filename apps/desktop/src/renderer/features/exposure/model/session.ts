/**
 * The Agent Session whose checkout Exposure maps: the selected one when it's in the Workspace,
 * else the Workspace's most recently updated one, since choosing a Workspace clears the session.
 */
import type { SessionId, SessionSummary, WorkspaceId } from "@polaris/protocol";

export const sessionFor = (
  sessions: Iterable<SessionSummary>,
  workspaceId: WorkspaceId,
  selected: SessionId | null
): SessionId | null => {
  let newest: SessionSummary | null = null;

  for (const entry of sessions) {
    if (entry.session.workspaceId !== workspaceId) continue;

    if (entry.session.id === selected) return selected;

    if (newest === null || entry.session.updatedAt > newest.session.updatedAt) newest = entry;
  }

  return newest?.session.id ?? null;
};

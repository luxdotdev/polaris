import { SessionId, WorkspaceId, type VulnerabilityId } from "@polaris/protocol";
import { createContext, useContext } from "react";
import { openVulnerabilities } from "../../../../routes/vulnerabilities.ts";
import { useApp, useShellActions } from "../../../../shell/hooks.ts";

/** The session a row belongs to, for what an item alone can't say (a `notify` banner's record). */
export interface SessionTarget {
  readonly hostKey: string;
  readonly sessionId: SessionId;
}

export const SessionTargetContext = createContext<SessionTarget | null>(null);

export const useSessionTarget = (): SessionTarget | null => useContext(SessionTargetContext);

/** A session's title on the row's own Host; null outside a session or when the Host has none. */
export const useSessionTitle = (id: string | undefined): string | null => {
  const target = useSessionTarget();

  return useApp((s) => {
    if (target === null || id === undefined) return null;

    const title = s.hostModels[target.hostKey]?.sessions.get(SessionId.make(id))?.session.title;

    return title === undefined || title === "" ? null : title;
  });
};

/** Workspaces' names on the row's own Host, joined; null unless the Host knows every one. */
export const useWorkspaceNames = (ids: ReadonlyArray<string> | undefined): string | null => {
  const target = useSessionTarget();

  return useApp((s) => {
    const workspaces = target === null ? undefined : s.hostModels[target.hostKey]?.workspaces;

    if (workspaces === undefined || ids === undefined || ids.length === 0) return null;

    const names = ids.map((id) => workspaces.get(WorkspaceId.make(id))?.name);

    return names.every((name) => name !== undefined && name !== "") ? names.join(", ") : null;
  });
};

/** Opens a session the row names on the row's own Host; null outside a session. */
export const useOpenSession = (): ((id: string) => void) | null => {
  const target = useSessionTarget();
  const { selectSession } = useShellActions();

  if (target === null) return null;

  return (id) => selectSession({ hostKey: target.hostKey, sessionId: SessionId.make(id) });
};

/**
 * Opens the Vulnerabilities view on the row's own session's Workspace, at `id` when the row
 * names a record; null outside a session or before the session's Workspace is known.
 */
export const useOpenVulnerabilities = (): ((id: VulnerabilityId | null) => void) | null => {
  const target = useSessionTarget();
  const actions = useShellActions();

  const workspaceId = useApp((s) =>
    target === null
      ? null
      : (s.hostModels[target.hostKey]?.sessions.get(target.sessionId)?.session.workspaceId ?? null)
  );

  if (target === null || workspaceId === null) return null;

  return (vulnerabilityId) => {
    actions.selectSession(target);
    openVulnerabilities(actions, {
      view: "vulnerabilities",
      hostKey: target.hostKey,
      workspaceId,
      vulnerabilityId,
    });
  };
};

/** Inside a session or Workspace, from the store; a session's feed is open only while inside it. */
import { useMemo } from "react";
import { useApp, useSessionFeed } from "../../../../shell/hooks.ts";
import { emptySessionModel } from "../../../../store/sessionModel.ts";
import { sessionKey } from "../../../../store/store.ts";
import type { MissionItem } from "../../model/types.ts";
import { focusedItemId, insideListGroups, type ListGroup } from "../rows.ts";
import { useStable } from "../stable.ts";
import { INSIDE_LABELS, insideEmpty } from "./copy.ts";
import {
  insideFeed,
  type InsideGroup,
  insideSession,
  insideWorkspace,
  mergeInside,
} from "./inside.ts";
import type { PromptState, SessionTarget, WorkspaceTarget } from "./state.ts";

export interface Inside {
  readonly kind: "session" | "workspace";
  readonly groups: ReadonlyArray<ListGroup>;
  /** What the list says without a row. */
  readonly empty: string;
  /** False once the session or Workspace left the store. */
  readonly found: boolean;
}

const NONE: ReadonlyArray<InsideGroup> = [];

const useGroups = (
  target: SessionTarget | WorkspaceTarget | null,
  items: ReadonlyArray<MissionItem>,
  text: string
) => {
  const model = useApp((s) => (target === null ? undefined : s.hostModels[target.hostKey]));
  const sessionId = target?.kind === "session" ? target.sessionId : null;

  useSessionFeed(target?.hostKey ?? "", sessionId);

  const session =
    useApp((s) =>
      target === null || sessionId === null
        ? undefined
        : s.sessions[sessionKey(target.hostKey, sessionId)]
    ) ?? emptySessionModel;

  const groups = useMemo(() => {
    if (target === null || model === undefined) return NONE;

    return target.kind === "session"
      ? insideSession(target, session, text)
      : insideWorkspace(items, model, target, text);
  }, [target, model, session, items, text]);

  const found =
    target?.kind === "session"
      ? model?.sessions.has(target.sessionId) === true
      : target !== null && model?.workspaces.has(target.workspaceId) === true;

  return { groups, found, synchronized: sessionId === null || session.synchronized };
};

/** Null outside a drill-in, and inside a Lead, which has its own tree (`useDrill`). */
export const useInside = (
  prompt: PromptState,
  items: ReadonlyArray<MissionItem>,
  focusedId: string | null
): Inside | null => {
  const target = prompt.drill?.kind === "lead" ? null : prompt.drill;
  const text = prompt.text.trim();
  const { groups, found, synchronized } = useGroups(target, items, text);

  const connected = useApp((s) =>
    s.hosts.some((h) => h.key === target?.hostKey && h.status.state === "connected")
  );

  const shown = useStable(
    groups,
    (before, next) => {
      const all = before.flatMap((g) => g.items);

      return mergeInside(before, next, focusedItemId(all, focusedId));
    },
    `${target?.rowId ?? ""}\u0001${text}`
  );

  if (target === null) return null;

  return {
    kind: target.kind,
    groups: insideListGroups(shown, INSIDE_LABELS),
    empty: insideEmpty(target.kind, insideFeed(synchronized, connected), text),
    found,
  };
};

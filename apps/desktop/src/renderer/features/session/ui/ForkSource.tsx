/**
 * "Fork a turn" on the new-session page: pick a session in this Workspace,
 * then one of its finished Turns. The session's feed opens to list its Turns.
 */
import type { SessionId, TurnId, WorkspaceId } from "@polaris/protocol";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@polaris/ui";
import { useEffect, useSyncExternalStore } from "react";
import { emptyHostModel, sessionsOf } from "../../../store/hostModel.ts";
import type { SessionData } from "../../../store/plain.ts";
import { useApp } from "../../../shell/hooks.ts";
import { useHostAway, useSession } from "../hooks.ts";
import { groupTurns } from "../model/turnGroups.ts";
import { forkPage, forkPicks, pickTurn, TurnSourceView, turnSourceOf } from "./forkSourceView.ts";

export interface ForkSourceValue {
  readonly session: SessionData;
  readonly turnId: TurnId;
}

export interface ForkSourceProps {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: SessionId | null;
  readonly onSession: (sessionId: SessionId) => void;
  readonly onChange: (value: ForkSourceValue | null) => void;
}

const Caption = ({ children }: { readonly children: string }) => (
  <span className="text-caption text-text-subtle">{children}</span>
);

const TurnSelect = ({
  hostKey,
  workspaceId,
  sessionId,
  onChange,
}: {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: SessionId;
  readonly onChange: (value: ForkSourceValue | null) => void;
}) => {
  const model = useSession(hostKey, sessionId);
  const { away } = useHostAway(hostKey);
  const page = forkPage(hostKey, workspaceId);
  const pick = useSyncExternalStore(forkPicks.subscribe, () => forkPicks.get(page));

  // One entry per shown Turn: it forks after the last of its Turns that finished.
  const done = groupTurns(model.turns)
    .flatMap((group) => {
      const last = group.views.findLast((v) => v.turn.status !== "working");

      return last === undefined ? [] : [{ number: group.number, turnId: last.turn.id }];
    })
    .toReversed();

  const { session } = model;

  const view = turnSourceOf({
    loaded: session !== null,
    away,
    done: done.map((t) => t.turnId),
    picked: pick.context.sessionId === sessionId ? pick.context.turnId : null,
  });

  const turnId = TurnSourceView.$is("Ready")(view) ? view.turnId : null;

  // What the page forks is what the select shows: both read `view`.
  useEffect(() => {
    onChange(session === null || turnId === null ? null : { session, turnId });
  }, [session, turnId, onChange]);

  // A source no longer listed (archived, or its Turns gone) leaves nothing to fork.
  useEffect(() => () => onChange(null), [onChange]);

  return TurnSourceView.$match(view, {
    Loading: () => <Caption>Loading turns…</Caption>,
    Away: ({ text }) => <Caption>{text}</Caption>,
    NoTurns: () => <Caption>No finished turns</Caption>,
    Ready: ({ turnId: shown }) => (
      <Select value={shown} onValueChange={(id) => pickTurn(page, sessionId, done, id)}>
        <SelectTrigger className="w-40" aria-label="Turn">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {done.map((t) => (
            <SelectItem key={t.turnId} value={t.turnId}>
              Turn {t.number}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ),
  });
};

export const ForkSource = ({
  hostKey,
  workspaceId,
  sessionId,
  onSession,
  onChange,
}: ForkSourceProps) => {
  const model = useApp((s) => s.hostModels[hostKey]) ?? emptyHostModel;
  const sessions = sessionsOf(model, workspaceId).filter((e) => e.session.turnCount > 0);
  const listed = sessionId !== null && sessions.some((e) => e.session.id === sessionId);

  if (sessions.length === 0)
    return <p className="text-caption text-text-default">No sessions here have a turn to fork</p>;

  return (
    <div className="flex w-full items-center gap-2" data-testid="fork-source">
      <Select
        value={sessionId ?? ""}
        onValueChange={(id) => {
          const entry = sessions.find((e) => e.session.id === id);

          if (entry !== undefined) onSession(entry.session.id);
        }}
      >
        <SelectTrigger className="min-w-0 flex-1" aria-label="Session to fork">
          <SelectValue placeholder="Choose a session" />
        </SelectTrigger>
        <SelectContent>
          {sessions.map((e) => (
            <SelectItem key={e.session.id} value={e.session.id}>
              {e.session.title === "" ? "Untitled session" : e.session.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {sessionId === null || !listed ? null : (
        <TurnSelect
          hostKey={hostKey}
          workspaceId={workspaceId}
          sessionId={sessionId}
          onChange={onChange}
        />
      )}
    </div>
  );
};

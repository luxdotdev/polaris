/**
 * The sidebar's Shared with you (Paper SS4; DESIGN.md, Shared Sessions): Invites first, with
 * Open and Decline and the commit email that will credit you, then the sessions others shared
 * with you, grouped by owner. Hidden while there are none (rule/solo-is-unchanged).
 */
import { SessionId } from "@polaris/protocol";
import { Button, cn, PixelCheckIcon, Row, SectionHeader, showToast } from "@polaris/ui";
import { createElement, useMemo, useSyncExternalStore } from "react";
import type {
  InviteView,
  SharedSessionView,
  SharedWithMeView,
} from "../../../../shared/sharingContract.ts";
import { age, sessionStateLabel } from "../../../shell/copy.ts";
import { SessionGlyph } from "../../../shell/glyphs.tsx";
import {
  useApp,
  useConnection,
  useNavigation,
  useSelection,
  useShellActions,
} from "../../../shell/hooks.ts";
import type { Selection } from "../../../routes/selection.ts";
import { buttonProps } from "../../../shell/sidebar/SessionRow.tsx";
import { useNow } from "../../../shell/useNow.ts";
import { shownState } from "../../../routes/topBar.ts";
import { polaris } from "../../bridge.ts";
import { useSharedView } from "../data/feeds.ts";
import { inviteFrom, ownerGroups, roleLabel, sharedLine } from "../model/copy.ts";
import { PersonAvatar } from "./Avatar.tsx";
import {
  acceptInvite,
  declineInvite,
  type InviteDeps,
  inviteFailure,
  inviteIdle,
  inviteKey,
  invites,
} from "./invite.ts";

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** Where the user is, for "still where they pressed Open". */
const placeOf = (s: Selection) =>
  [s.mode, s.pane, s.hostKey, s.sessionId, s.shared?.hostKey, s.shared?.sessionId].join("\u0000");

/** The app's side of an Invite's Open and Decline (`invite.ts`). */
const useInviteDeps = (): InviteDeps => {
  const { store } = useConnection();
  const navigation = useNavigation();

  return useMemo(
    () => ({
      accept: (invite) =>
        polaris().request("sharing.invite.accept", {
          accountId: invite.accountId,
          inviteId: invite.inviteId,
        }),
      decline: (invite) =>
        polaris().request("sharing.invite.decline", {
          accountId: invite.accountId,
          inviteId: invite.inviteId,
        }),
      listed: (hostKey) => store.getState().sharedHosts.some((h) => h.key === hostKey),
      watch: (onChange) => {
        const offApp = store.subscribe(onChange);
        const offNav = navigation.store.subscribe(onChange);

        return () => {
          offApp();
          offNav();
        };
      },
      place: () => placeOf(navigation.current()),
      open: (target) => navigation.actions.selectSession(target),
      after: (ms, run) => {
        const timer = setTimeout(run, ms);

        return () => clearTimeout(timer);
      },
      notify: (text) =>
        showToast({
          source: "starlight",
          icon: createElement(PixelCheckIcon, { size: 16 }),
          title: "Invite accepted",
          message: text,
        }),
    }),
    [store, navigation]
  );
};

const InviteCard = ({ invite }: { readonly invite: InviteView }) => {
  const deps = useInviteDeps();
  const key = inviteKey(invite);
  const snapshot = useSyncExternalStore(invites.subscribe, () => invites.get(key));
  const ready = inviteIdle(snapshot);
  const failure = inviteFailure(snapshot);

  return (
    <div
      className="border-hairline bg-surface-raised mx-1 flex gap-2.5 rounded-[10px] border p-3"
      data-testid="share-invite"
    >
      <PersonAvatar person={invite.owner} size={20} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-body text-text-default">
          {inviteFrom(invite.owner)} shared{" "}
          <span className="text-text-strong font-medium">{invite.title}</span> with you
        </p>
        <p className="text-caption text-text-subtle">
          {roleLabel(invite.role)} · until {shortDate(invite.expiresAt)}
        </p>
        <p className="text-caption text-text-subtle">
          Accepting credits your commits to {invite.commitEmail}.
        </p>
        {failure === null ? null : (
          <p className="text-caption text-failed-text" data-testid="share-invite-failure">
            {failure}
          </p>
        )}
        <div className="flex items-center gap-1 pt-1">
          <Button
            variant="primary"
            size="xs"
            disabled={!ready}
            onClick={() => void acceptInvite(deps, invite)}
          >
            Open
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!ready}
            onClick={() => void declineInvite(deps, invite)}
          >
            Decline
          </Button>
        </div>
      </div>
    </div>
  );
};

const SharedRow = ({ view, now }: { readonly view: SharedSessionView; readonly now: number }) => {
  const { selectSession } = useShellActions();
  const { shared } = useSelection();
  const sessionId = SessionId.make(view.sessionId);

  const entry = useApp((s) => s.hostModels[view.hostKey]?.sessions.get(sessionId));
  const selected = shared?.hostKey === view.hostKey && shared.sessionId === sessionId;
  const state = entry === undefined ? null : shownState(entry);
  const gone = view.hostOffline || view.ended;

  return (
    <Row
      {...buttonProps(() => selectSession({ hostKey: view.hostKey, sessionId }))}
      aria-current={selected}
      data-testid="shared-session"
      variant="session"
      selected={selected}
      tone={gone ? "quiet" : "default"}
      leading={
        <span className={cn("flex size-4 items-center justify-center", gone && "opacity-50")}>
          <SessionGlyph
            state={gone || state === null ? "dormant" : state}
            harness={entry?.session.harness ?? "claude"}
            size={14}
          />
        </span>
      }
      title={
        <span className={cn(gone && "text-text-subtle")}>
          {entry?.session.title || view.title || "Untitled session"}
        </span>
      }
      description={sharedLine(view, state === null ? null : capitalized(sessionStateLabel[state]))}
      meta={entry === undefined ? undefined : age(entry.session.createdAt, now)}
    />
  );
};

export const SharedWithYou = () => {
  const view = useSharedView();

  if (view === null || view.invites.length + view.sessions.length === 0) return null;

  return <SharedList view={view} />;
};

/** The section itself: only it keeps the minute clock, so an app with nothing shared sleeps. */
const SharedList = ({ view }: { readonly view: SharedWithMeView }) => {
  const now = useNow();
  const groups = ownerGroups(view.sessions, view.accounts);

  return (
    <div className="flex flex-col gap-1 px-2 pt-3" data-testid="shared-with-you">
      <SectionHeader>Shared with you · {view.invites.length + view.sessions.length}</SectionHeader>
      {view.invites.map((invite) => (
        <InviteCard key={`${invite.accountId}:${invite.inviteId}`} invite={invite} />
      ))}
      {groups.map((group) => (
        <div key={group.key} className="flex flex-col">
          <div className="text-caption text-text-subtle flex h-7 items-center gap-1.5 px-2">
            <PersonAvatar person={group.owner} size={16} />
            <span className="truncate">{group.owner.name ?? `@${group.owner.login}`}</span>
            {group.via === null ? null : <span className="text-text-faint">· via {group.via}</span>}
          </div>
          {group.sessions.map((session) => (
            <SharedRow key={`${session.hostKey}:${session.sessionId}`} view={session} now={now} />
          ))}
        </div>
      ))}
    </div>
  );
};

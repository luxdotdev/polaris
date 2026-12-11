/**
 * The Input column (264px): the selected Workspace's Agent Sessions in the
 * Workspace bar, or the selected machine's sessions grouped by Workspace in
 * the machine bar; the Sessions / Needs you switch; "Needs you elsewhere".
 */
import { clientCopy } from "../../../shared/clientCopy.ts";
import type { Workspace } from "@polaris/protocol";
import {
  Button,
  DisclosureChevron,
  GearIcon,
  IconButton,
  Kbd,
  PlusIcon,
  SectionHeader,
  SegmentedControl,
} from "@polaris/ui";
import { useMemo } from "react";
import { slots } from "../../app/slots.tsx";
import {
  inboxKey,
  useDismissAll,
  useDismissedSessions,
  useNeedsYouCount,
} from "../../features/needs-you/index.ts";
import {
  ReviewsGroup,
  reviewsKey,
  sectionsOf,
  useConstellationCount,
} from "../../features/sessions/index.ts";
import { type SidebarView, sessionOrder, workspaceKey } from "../../routes/selection.ts";
import {
  activeSessions,
  listedWorkspaces,
  shownState,
  shownWorkspaces,
} from "../../routes/topBar.ts";
import { WorkspaceChipMenu } from "../TopBarMenus.tsx";
import { emptyHostModel, type HostModel, type SessionEntry } from "../../store/hostModel.ts";
import type { HostView } from "../../../shared/api.ts";
import { age, homePath, plural, workspaceFooter } from "../copy.ts";
import { HostStateNote } from "../HostState.tsx";
import { useApp, useNav, useSelection, useShellActions } from "../hooks.ts";
import { useNow } from "../useNow.ts";
import { Elsewhere } from "./Elsewhere.tsx";
import { ScheduleButton } from "../../features/schedule/index.ts";
import { SidebarTop, WorkspaceHeader } from "./WorkspaceHeader.tsx";
import { SharedWithYou } from "../../features/sharing/index.ts";
import { rowEntry } from "../../features/session/model/watchRuns.ts";
import { CompactSessionRow } from "./SessionRow.tsx";
import { SidebarBody, sidebarBodyOf } from "./sidebarView.ts";
import { commandShortcut } from "../../../shared/keymap.ts";

const useHostModel = (hostKey: string | null) =>
  useApp((s) => (hostKey === null ? undefined : s.hostModels[hostKey])) ?? emptyHostModel;

const ViewSwitch = () => {
  const { sidebar } = useSelection();
  const { showSidebar } = useShellActions();
  const waiting = useNeedsYouCount();

  return (
    <SegmentedControl<SidebarView>
      aria-label="Sidebar view"
      variant="fill"
      pill
      value={sidebar}
      onValueChange={showSidebar}
      options={[
        { value: "sessions", label: "Sessions" },
        {
          value: "needs-you",
          label: "Needs you",
          badge:
            waiting > 0 ? (
              <span className="text-micro text-needs-you-text">{waiting}</span>
            ) : undefined,
        },
      ]}
    />
  );
};

interface HeaderProps {
  /** The body under it (`sidebarBodyOf`): the inbox gets the inbox's header. */
  readonly body: SidebarBody;
  readonly title: string;
  readonly caption: string;
  readonly canStart: boolean;
  readonly host?: HostView | undefined;
  /** The Workspace in view, whose right-click menu the title opens. */
  readonly workspace?: { readonly hostKey: string; readonly workspace: Workspace } | undefined;
}

/** Paper 10: over the inbox the header is the inbox's, with Dismiss all. */
const useInboxHeader = (body: SidebarBody) => {
  const { items, dismissAll } = useDismissAll();

  if (!SidebarBody.$is("Inbox")(body)) return null;

  return {
    caption: items.length === 0 ? "Nothing waiting" : `${items.length} waiting`,
    dismissAll: items.length === 0 ? null : dismissAll,
  };
};

const Header = ({ body, title, caption, canStart, host, workspace }: HeaderProps) => {
  const { startNewSession } = useShellActions();
  const inbox = useInboxHeader(body);
  // The clock sits beside "+" wherever "+" shows: a Workspace, its Host, or the empty state.
  const scheduleHost = workspace?.hostKey ?? host?.key;

  const actions =
    inbox?.dismissAll || canStart ? (
      <>
        {inbox?.dismissAll ? (
          <Button
            variant="ghost"
            size="xs"
            data-testid="dismiss-all"
            title={`Dismiss every item on ${clientCopy().machine} · each comes back if its session changes`}
            onClick={inbox.dismissAll}
          >
            Dismiss all
          </Button>
        ) : null}
        {canStart && scheduleHost !== undefined && inbox === null ? (
          <ScheduleButton hostKey={scheduleHost} workspaceId={workspace?.workspace.id ?? null} />
        ) : null}
        {canStart ? (
          <IconButton
            label="New session"
            icon={<PlusIcon />}
            shortcut={commandShortcut("session.new")}
            onClick={startNewSession}
          />
        ) : null}
      </>
    ) : undefined;

  return (
    <SidebarTop className="pb-2">
      <WorkspaceHeader
        name={inbox === null ? title : "Inbox"}
        caption={inbox === null ? caption : inbox.caption}
        captionTitle={inbox === null ? caption : undefined}
        actions={actions}
        wrap={
          workspace === undefined || inbox !== null
            ? undefined
            : (heading) => (
                <WorkspaceChipMenu item={workspace} current>
                  {heading}
                </WorkspaceChipMenu>
              )
        }
      />
      {host === undefined ? null : <HostStateNote host={host} />}
      <ViewSwitch />
    </SidebarTop>
  );
};

interface WorkspaceListProps {
  readonly hostKey: string;
  readonly model: HostModel;
  readonly workspace: Workspace;
}

const WorkspaceSessions = ({ hostKey, model, workspace }: WorkspaceListProps) => {
  const now = useNow();

  const entries = useMemo(
    () => [...activeSessions(model, workspace.id)].sort(sessionOrder),
    [model, workspace.id]
  );

  return (
    <div className="flex flex-col gap-0.5 px-2 pt-2">
      <slots.SessionList
        hostKey={hostKey}
        model={model}
        entries={entries}
        now={now}
        scope={workspaceKey(hostKey, workspace.id)}
        empty={`None in ${workspace.name}`}
        workspaceId={workspace.id}
      />
    </div>
  );
};

/** Machine groups show this many sessions, loudest first, then "N more". */
const GROUP_CAP = 3;

/** Dismissed from Needs You on this Mac (`useDismissedSessions`): such a row shows calm. */
type Dismissed = ReadonlySet<string>;

const isDismissed = (dismissed: Dismissed, hostKey: string, entry: SessionEntry) =>
  dismissed.has(inboxKey(hostKey, entry.session.id));

const hiddenSummary = (
  hostKey: string,
  rest: ReadonlyArray<SessionEntry>,
  dismissed: Dismissed
) => {
  const shown = (e: SessionEntry) => shownState(rowEntry(e), isDismissed(dismissed, hostKey, e));

  const states = [...new Set(rest.map(shown))].map(
    (s) => s.charAt(0).toUpperCase() + s.slice(1).replace("-", " ")
  );

  return `${rest.length} more, ${states.join(", ")}`;
};

const MachineGroup = ({
  hostKey,
  model,
  workspace,
  now,
  dismissed,
}: WorkspaceListProps & { readonly now: number; readonly dismissed: Dismissed }) => {
  const { toggleFolded } = useShellActions();
  const key = workspaceKey(hostKey, workspace.id);
  const folded = useNav((s) => s.folded[key]);
  const { sessionId, workspaceId } = useSelection();

  // Pinned and Reviews sessions sit in their own sections above and below the groups.
  const entries = useMemo(
    () =>
      sectionsOf([...activeSessions(model, workspace.id)].sort(sessionOrder), (e) => e).sessions,
    [model, workspace.id]
  );

  // Opens for what its rows show: a dismissed or Watch Turn session reads calm here as there.
  const lively = entries.some(
    (e) =>
      e.session.id === sessionId ||
      !["idle", "dormant"].includes(shownState(rowEntry(e), isDismissed(dismissed, hostKey, e)))
  );

  const open = folded === undefined ? lively : !folded;
  const shown = entries.slice(0, GROUP_CAP);
  const rest = entries.slice(GROUP_CAP);

  return (
    <div className="flex flex-col px-2 pt-2">
      <WorkspaceChipMenu item={{ hostKey, workspace }} current={workspace.id === workspaceId}>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => toggleFolded(key, !open)}
          className="h-tree-row text-caption flex cursor-default items-center gap-1.5 px-2"
        >
          <DisclosureChevron open={open} className="text-text-faint" />
          <span
            className="text-text-subtle flex-1 truncate text-left font-medium"
            title={workspace.path}
          >
            {workspace.name}
          </span>
          {workspace.hidden ? <span className="text-text-faint">hidden</span> : null}
          <span className="text-text-subtle tabular">{entries.length}</span>
        </button>
      </WorkspaceChipMenu>
      {open
        ? shown.map((entry) => (
            <CompactSessionRow
              key={entry.session.id}
              hostKey={hostKey}
              entry={entry}
              now={now}
              meta={age(entry.session.createdAt, now)}
              dismissed={isDismissed(dismissed, hostKey, entry)}
            />
          ))
        : null}
      {open && rest.length > 0 ? (
        <p className="text-caption text-text-subtle pt-1 pr-2 pl-[34px]">
          {hiddenSummary(hostKey, rest, dismissed)}
        </p>
      ) : null}
    </div>
  );
};

/** `keycapOnly` gives a long caption the room: the hint keeps its name as its label. */
const Footer = ({
  caption,
  keycapOnly,
}: {
  readonly caption: string;
  readonly keycapOnly: boolean;
}) => {
  const { openJump, openSettings } = useShellActions();

  return (
    <div className="pl-panel flex h-12 shrink-0 items-center gap-2 pr-2">
      <button
        type="button"
        onClick={openJump}
        aria-label={keycapOnly ? "Go anywhere" : undefined}
        title={keycapOnly ? "Go anywhere" : undefined}
        className="flex shrink-0 cursor-default items-center gap-2"
      >
        <Kbd>K</Kbd>
        {keycapOnly ? null : (
          <span className="text-caption text-text-subtle whitespace-nowrap">Go anywhere</span>
        )}
      </button>
      <span className="flex-1" />
      {/* On the dawn ridge the subtle line darkens to stay legible (DESIGN.md, The horizon). */}
      <span className="text-caption min-w-0 truncate text-[light-dark(#4a4c52,var(--color-text-subtle))]">
        {caption}
      </span>
      <IconButton
        label="Settings"
        shortcut={commandShortcut("settings.open")}
        size="sm"
        icon={<GearIcon size={14} />}
        className="text-text-subtle"
        onClick={() => openSettings()}
      />
    </div>
  );
};

const WorkspaceSidebar = () => {
  const { hostKey, workspaceId, sidebar } = useSelection();
  const model = useHostModel(hostKey);
  const dismissed = useDismissedSessions();
  const host = useApp((s) => s.hosts.find((h) => h.key === hostKey));

  // The chosen Host; with none chosen yet, this Mac.
  const shown = useApp(
    (s) => s.hosts.find((h) => h.key === hostKey) ?? s.hosts.find((h) => h.kind === "local")
  );

  const hostCount = useApp((s) => s.hosts.length);
  const workspace = workspaceId === null ? undefined : model.workspaces.get(workspaceId);
  const constellations = useConstellationCount(hostKey, workspaceId);

  const placed = hostKey !== null && workspace !== undefined && host !== undefined;
  const body = sidebarBodyOf({ sidebar, placed });

  // New session still works here: it starts in the Host's home directory (onboarding).
  if (!placed) {
    return (
      <SidebarFrame
        header={
          <Header
            body={body}
            title="No workspace yet"
            caption={shown === undefined ? "No hosts yet" : shown.label}
            canStart={shown?.status.state === "connected"}
            host={shown}
          />
        }
        footer={hostCount === 0 ? "" : plural(hostCount, "host")}
      >
        {SidebarBody.$is("Inbox")(body) ? (
          <slots.NeedsYouInbox />
        ) : (
          <>
            <div className="flex flex-col px-2 pt-2">
              <SectionHeader empty="None yet">Sessions</SectionHeader>
            </div>
            <SharedWithYou />
          </>
        )}
      </SidebarFrame>
    );
  }

  const sessions = activeSessions(model, workspace.id);

  const worktrees = [...model.worktrees.values()].filter(
    (w) => w.workspaceId === workspace.id && !w.isMain
  );

  const schedules = [...model.schedules.values()].filter((s) => s.workspaceId === workspace.id);

  const sessionsLine = workspaceFooter(sessions.length, worktrees.length, schedules.length);

  return (
    <SidebarFrame
      header={
        <Header
          body={body}
          title={workspace.name}
          caption={`${host.label} · ${homePath(workspace.path, host.status.host?.homeDir ?? null)}`}
          canStart
          host={host}
          workspace={{ hostKey, workspace }}
        />
      }
      footer={constellations === 0 ? sessionsLine : plural(constellations, "constellation")}
      keycapOnly={constellations === 0 && schedules.length > 0}
    >
      {SidebarBody.$is("Inbox")(body) ? (
        <slots.NeedsYouInbox />
      ) : (
        <>
          <WorkspaceSessions hostKey={hostKey} model={model} workspace={workspace} />
          <SharedWithYou />
          <Elsewhere hostKey={hostKey} workspaceId={workspace.id} dismissed={dismissed} />
        </>
      )}
    </SidebarFrame>
  );
};

const MachineSidebar = () => {
  const { hostKey, sidebar, workspaceId } = useSelection();
  const model = useHostModel(hostKey);
  const dismissed = useDismissedSessions();
  const host = useApp((s) => s.hosts.find((h) => h.key === hostKey));
  const now = useNow();

  // A hidden Workspace is listed while it's open or a session in it needs you (topBar.ts).
  const listed = useMemo(
    () =>
      hostKey === null ? [] : listedWorkspaces({ hostKey, model, open: { hostKey, workspaceId } }),
    [hostKey, model, workspaceId]
  );

  const workspaces = listed.map((w) => w.workspace);
  const shownCount = listed.filter((w) => !w.hidden).length;

  const body = sidebarBodyOf({ sidebar, placed: hostKey !== null && host !== undefined });

  if (hostKey === null || host === undefined) {
    return (
      <SidebarFrame
        header={<Header body={body} title="Polaris" caption="No hosts yet" canStart={false} />}
        footer=""
      >
        {SidebarBody.$is("Inbox")(body) ? <slots.NeedsYouInbox /> : null}
      </SidebarFrame>
    );
  }

  const sessions = activeSessions(model).length;

  return (
    <SidebarFrame
      header={
        <Header
          body={body}
          title={host.label}
          caption={plural(sessions, "session")}
          canStart={workspaces.length > 0}
          host={host}
        />
      }
      footer={plural(shownCount, "workspace")}
    >
      {SidebarBody.$is("Inbox")(body) ? (
        <slots.NeedsYouInbox />
      ) : (
        <>
          <MachinePinned hostKey={hostKey} model={model} now={now} dismissed={dismissed} />
          {workspaces.map((workspace) => (
            <MachineGroup
              key={workspace.id}
              hostKey={hostKey}
              model={model}
              workspace={workspace}
              now={now}
              dismissed={dismissed}
            />
          ))}
          <MachineReviews hostKey={hostKey} model={model} now={now} dismissed={dismissed} />
          <SharedWithYou />
          <Elsewhere hostKey={hostKey} workspaceId={null} dismissed={dismissed} />
        </>
      )}
    </SidebarFrame>
  );
};

interface MachineSectionProps {
  readonly hostKey: string;
  readonly model: HostModel;
  readonly now: number;
  readonly dismissed: Dismissed;
}

/** The machine's sections across its shown Workspaces (Paper 12b). */
const useMachineSections = (model: HostModel) =>
  useMemo(() => {
    const shown = new Set(shownWorkspaces(model).map((w) => w.id));

    const entries = activeSessions(model)
      .filter((e) => shown.has(e.session.workspaceId))
      .sort(sessionOrder);

    return sectionsOf(entries, (e) => e);
  }, [model]);

const compactRows = (
  { hostKey, now, dismissed }: Omit<MachineSectionProps, "model">,
  entries: ReadonlyArray<SessionEntry>
) =>
  entries.map((entry) => (
    <CompactSessionRow
      key={entry.session.id}
      hostKey={hostKey}
      entry={entry}
      now={now}
      meta={age(entry.session.createdAt, now)}
      dismissed={isDismissed(dismissed, hostKey, entry)}
    />
  ));

const MachinePinned = ({ model, ...at }: MachineSectionProps) => {
  const { pinned } = useMachineSections(model);

  if (pinned.length === 0) return null;

  return (
    <div className="flex flex-col px-2 pt-2">
      <SectionHeader>Pinned</SectionHeader>
      {compactRows(at, pinned)}
    </div>
  );
};

const MachineReviews = ({ model, ...at }: MachineSectionProps) => {
  const { reviews } = useMachineSections(model);

  return (
    <div className="flex flex-col px-2">
      <ReviewsGroup foldKey={reviewsKey(at.hostKey)} entries={reviews}>
        {compactRows(at, reviews)}
      </ReviewsGroup>
    </div>
  );
};

interface FrameProps {
  readonly header: React.ReactNode;
  readonly footer: string;
  /** The footer names schedules: its hint shrinks to the keycap so the line stays whole. */
  readonly keycapOnly?: boolean;
  readonly children?: React.ReactNode;
}

const SidebarFrame = ({ header, footer, keycapOnly = false, children }: FrameProps) => (
  <aside aria-label="Sessions" className="flex w-[288px] shrink-0 flex-col">
    {/* The header sits where every view's does (ENG-1246); the rows keep their inset. */}
    {header}
    {/* The list fades out above the horizon, so no legible row sits on its moon or stars. */}
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [mask-image:linear-gradient(to_bottom,black_calc(100%-128px),transparent_calc(100%-72px))] pr-1 pb-32 pl-2">
      {children}
    </div>
    <div className="pr-1 pl-2">
      <Footer caption={footer} keycapOnly={keycapOnly} />
    </div>
  </aside>
);

export const Sidebar = () => {
  const { topBar } = useSelection();

  return topBar === "workspaces" ? <WorkspaceSidebar /> : <MachineSidebar />;
};

/**
 * The Input column (264px): the open Workspace's Agent Sessions, the Sessions / Needs you
 * switch, and "Needs you elsewhere" for every other Workspace.
 */
import { clientCopy } from "../../../shared/clientCopy.ts";
import type { Workspace } from "@polaris/protocol";
import {
  Button,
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
  useDismissAll,
  useDismissedSessions,
  useNeedsYouCount,
} from "../../features/needs-you/index.ts";
import { useConstellationCount } from "../../features/sessions/index.ts";
import { type SidebarView, sessionOrder, workspaceKey } from "../../routes/selection.ts";
import { activeSessions } from "../../routes/topBar.ts";
import { WorkspaceChipMenu } from "../TopBarMenus.tsx";
import { emptyHostModel, type HostModel } from "../../store/hostModel.ts";
import type { HostView } from "../../../shared/api.ts";
import { homePath, plural, workspaceFooter } from "../copy.ts";
import { HostStateNote } from "../HostState.tsx";
import { useApp, useSelection, useShellActions } from "../hooks.ts";
import { useNow } from "../useNow.ts";
import { Elsewhere } from "./Elsewhere.tsx";
import { ScheduleButton } from "../../features/schedule/index.ts";
import { SidebarTop, WorkspaceHeader } from "./WorkspaceHeader.tsx";
import { hasClientCapability } from "../../features/bridge.ts";
import { SharedWithYou } from "../../features/sharing/index.ts";
import { SidebarBody, sidebarBodyOf } from "./sidebarView.ts";
import { commandShortcut } from "../../../shared/keymap.ts";

const useHostModel = (hostKey: string | null) =>
  useApp((s) => (hostKey === null ? undefined : s.hostModels[hostKey])) ?? emptyHostModel;

const ViewSwitch = ({ waiting }: { readonly waiting: number }) => {
  const { sidebar } = useSelection();
  const { showSidebar } = useShellActions();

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

/** Paper 10: over the inbox the header is the inbox's, counting what the badge counts. */
const InboxHeader = () => {
  const waiting = useNeedsYouCount();
  const { items, dismissAll } = useDismissAll();

  return (
    <SidebarTop className="pb-2">
      <WorkspaceHeader
        name="Inbox"
        caption={waiting === 0 ? "Nothing waiting" : `${waiting} waiting`}
        actions={
          items.length === 0 ? undefined : (
            <Button
              variant="ghost"
              size="xs"
              data-testid="dismiss-all"
              title={`Dismiss every item on ${clientCopy().machine} · each comes back if its session changes`}
              onClick={dismissAll}
            >
              Dismiss all
            </Button>
          )
        }
      />
      <ViewSwitch waiting={waiting} />
    </SidebarTop>
  );
};

interface HeaderProps {
  readonly title: string;
  readonly caption: string;
  readonly canStart: boolean;
  readonly host?: HostView | undefined;
  /** The Workspace in view, whose right-click menu the title opens. */
  readonly workspace?: { readonly hostKey: string; readonly workspace: Workspace } | undefined;
}

/** The header over a place's sessions or the placeholder: the place, New session, its Host's state. */
const Header = ({ title, caption, canStart, host, workspace }: HeaderProps) => {
  const { startNewSession } = useShellActions();
  const waiting = useNeedsYouCount();
  // The clock sits beside "+" wherever "+" shows: a Workspace, its Host, or the empty state.
  const scheduleHost = workspace?.hostKey ?? host?.key;

  const actions = canStart ? (
    <>
      {scheduleHost === undefined ? null : (
        <ScheduleButton hostKey={scheduleHost} workspaceId={workspace?.workspace.id ?? null} />
      )}
      <IconButton
        label="New session"
        icon={<PlusIcon />}
        shortcut={commandShortcut("session.new")}
        onClick={startNewSession}
      />
    </>
  ) : undefined;

  return (
    <SidebarTop className="pb-2">
      <WorkspaceHeader
        name={title}
        caption={caption}
        captionTitle={caption}
        actions={actions}
        wrap={
          workspace === undefined
            ? undefined
            : (heading) => (
                <WorkspaceChipMenu item={workspace} current>
                  {heading}
                </WorkspaceChipMenu>
              )
        }
      />
      {host === undefined ? null : <HostStateNote host={host} />}
      <ViewSwitch waiting={waiting} />
    </SidebarTop>
  );
};

/** The inbox under its own header, whatever place is chosen behind it. */
const InboxFrame = ({ footer, keycapOnly }: Omit<FrameProps, "header" | "children">) => (
  <SidebarFrame header={<InboxHeader />} footer={footer} keycapOnly={keycapOnly}>
    <slots.NeedsYouInbox />
  </SidebarFrame>
);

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

/** Sessions that need you outside the Workspace, without the ones dismissed here. */
const ElsewhereHere = ({
  hostKey,
  workspaceId,
}: {
  readonly hostKey: string;
  readonly workspaceId: Workspace["id"];
}) => <Elsewhere hostKey={hostKey} workspaceId={workspaceId} dismissed={useDismissedSessions()} />;

export const Sidebar = () => {
  const { hostKey, workspaceId, sidebar } = useSelection();
  const model = useHostModel(hostKey);
  const host = useApp((s) => s.hosts.find((h) => h.key === hostKey));

  // The chosen Host; with none chosen yet, this Mac.
  const shown = useApp(
    (s) => s.hosts.find((h) => h.key === hostKey) ?? s.hosts.find((h) => h.kind === "local")
  );

  const hostCount = useApp((s) => s.hosts.length);
  const workspace = workspaceId === null ? undefined : model.workspaces.get(workspaceId);
  const constellations = useConstellationCount(hostKey, workspaceId);

  const place =
    hostKey !== null && workspace !== undefined && host !== undefined
      ? { hostKey, workspace, host }
      : null;

  const body = sidebarBodyOf({ sidebar, placed: place !== null });

  const schedules =
    workspace === undefined
      ? []
      : [...model.schedules.values()].filter((s) => s.workspaceId === workspace.id);

  const sessionsLine = () => {
    if (workspace === undefined) return hostCount === 0 ? "" : plural(hostCount, "host");

    const worktrees = [...model.worktrees.values()].filter(
      (w) => w.workspaceId === workspace.id && !w.isMain
    );

    return workspaceFooter(
      activeSessions(model, workspace.id).length,
      worktrees.length,
      schedules.length
    );
  };

  const footer =
    place === null || constellations === 0
      ? sessionsLine()
      : plural(constellations, "constellation");

  const keycapOnly = place !== null && constellations === 0 && schedules.length > 0;

  return SidebarBody.$match(body, {
    Inbox: () => <InboxFrame footer={footer} keycapOnly={keycapOnly} />,
    // New session still works here: it starts in the Host's home directory (onboarding).
    Placeholder: () => (
      <SidebarFrame
        header={
          <Header
            title="No workspace yet"
            caption={shown === undefined ? "No hosts yet" : shown.label}
            canStart={shown?.status.state === "connected"}
            host={shown}
          />
        }
        footer={footer}
      >
        <div className="flex flex-col px-2 pt-2">
          <SectionHeader empty="None yet">Sessions</SectionHeader>
        </div>
        {hasClientCapability("accounts") ? <SharedWithYou /> : null}
      </SidebarFrame>
    ),
    Sessions: () =>
      place === null ? null : (
        <SidebarFrame
          header={
            <Header
              title={place.workspace.name}
              caption={`${place.host.label} · ${homePath(place.workspace.path, place.host.status.host?.homeDir ?? null)}`}
              canStart
              host={place.host}
              workspace={{ hostKey: place.hostKey, workspace: place.workspace }}
            />
          }
          footer={footer}
          keycapOnly={keycapOnly}
        >
          <WorkspaceSessions hostKey={place.hostKey} model={model} workspace={place.workspace} />
          {hasClientCapability("accounts") ? <SharedWithYou /> : null}
          <ElsewhereHere hostKey={place.hostKey} workspaceId={place.workspace.id} />
        </SidebarFrame>
      ),
  });
};

interface FrameProps {
  readonly header: React.ReactNode;
  readonly footer: string;
  /** The footer names schedules: its hint shrinks to the keycap so the line stays whole. */
  readonly keycapOnly?: boolean | undefined;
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

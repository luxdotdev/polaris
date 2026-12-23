/**
 * The terminal drawer under a pane (DESIGN.md, Terminal): a 28px strip while
 * hidden, a resizable drawer with tabs when shown. ⌃` toggles it. One per
 * Workspace, the same in Orchestrate and Edit; its tabs are the Workspace's
 * shell, any opened in a folder, and any hand-off terminals.
 */
import { Button, ChevronDownIcon, CloseIcon, cn, IconButton, Kbd } from "@polaris/ui";
import { type PointerEvent, type ReactNode, useEffect, useRef } from "react";
import { shortcutLabel } from "../../../../shared/chord.ts";
import { TERMINAL_TOGGLE } from "../../../../shared/keymap.ts";
import { hasClientCapability } from "../../bridge.ts";
import { useApp } from "../../../shell/hooks.ts";
import { emptyHostModel } from "../../../store/hostModel.ts";
import {
  activateTab,
  closeTab,
  reopenTab,
  setDrawerHeight,
  type TerminalPlace,
  toggleTerminal,
} from "../actions.ts";
import { endedLine } from "../model/launch.ts";
import {
  activeTab,
  clampHeight,
  type Drawer,
  showsInEdit,
  showsInOutput,
  type TerminalTab,
} from "../model/tabs.ts";
import { loaded } from "../loaded.ts";
import { drawerKey, useDrawer } from "../store.ts";
import { useToggleTarget } from "../toggleKey.ts";
import { SurfaceMenu, TabMenu } from "./TerminalMenus.tsx";
import { TerminalSurface } from "./TerminalSurface.tsx";

export interface TerminalDockProps {
  readonly hostKey: string;
  readonly workspaceId: string;
  readonly children: ReactNode;
  /** Under Orchestrate's Output: a tucked drawer (Output collapsed over it) shows as the strip. */
  readonly tuckable?: boolean;
}

const always = () => true;

export const toggleHint = () => shortcutLabel(TERMINAL_TOGGLE);

const useWorkspace = (hostKey: string, workspaceId: string) =>
  useApp((s) => (s.hostModels[hostKey] ?? emptyHostModel).workspaces.get(workspaceId));

/** Reattaches this Host's terminal feeds once its connection is back. */
const useReattach = (hostKey: string) => {
  const epoch = useApp((s) => {
    const status = s.hosts.find((h) => h.key === hostKey)?.status;

    return status?.state === "connected" ? status.epoch : null;
  });

  useEffect(() => {
    if (epoch !== null) loaded.runtime?.reattachDropped(hostKey);
  }, [hostKey, epoch]);
};

const Tab = ({
  tab,
  active,
  onSelect,
  onClose,
}: {
  readonly tab: TerminalTab;
  readonly active: boolean;
  readonly onSelect: () => void;
  readonly onClose: () => void;
}) => (
  <div
    className={cn(
      "group rounded-control flex h-7 max-w-64 min-w-0 items-center gap-1 pr-1 pl-2.5",
      active ? "bg-fill-selected text-text-strong" : "text-text-subtle hover:bg-fill-hover"
    )}
  >
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onSelect}
      className="text-label min-w-0 flex-1 cursor-default truncate text-left"
      data-testid="terminal-tab"
    >
      {tab.title}
    </button>
    <button
      type="button"
      aria-label={`Close ${tab.title}`}
      onClick={onClose}
      className={cn(
        "rounded-control text-text-subtle hover:text-text-default grid size-5 cursor-default place-items-center",
        active ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      )}
    >
      <CloseIcon size={10} />
    </button>
  </div>
);

interface EndedProps {
  readonly hostKey: string;
  readonly tab: TerminalTab;
  readonly onReopen: () => void;
}

const Ended = ({ hostKey, tab, onReopen }: EndedProps) => {
  const stop = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.status.host?.previousStop);
  const line = endedLine(tab.status, stop);

  if (line === null) return null;

  return (
    <div
      className="border-hairline bg-surface-sunken flex h-9 shrink-0 items-center gap-3 border-t px-3"
      data-testid="terminal-ended"
    >
      <span className="text-caption text-text-subtle min-w-0 flex-1 truncate">{line}</span>
      <Button size="sm" onClick={onReopen}>
        {tab.sessionId === null ? "Open a new terminal here" : "Run again"}
      </Button>
    </div>
  );
};

const Strip = ({ onToggle, count }: { readonly onToggle: () => void; readonly count: number }) => (
  <div className="border-hairline flex h-7 shrink-0 items-center border-t px-1.5">
    <Button
      variant="ghost"
      size="xs"
      onClick={onToggle}
      aria-expanded={false}
      data-testid="terminal-toggle"
    >
      Terminal
      {count > 1 ? <span className="text-text-subtle tabular">{count}</span> : null}
      <Kbd variant="plain">{toggleHint()}</Kbd>
    </Button>
  </div>
);

const useResize = (place: TerminalPlace, dock: React.RefObject<HTMLDivElement | null>) => {
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const box = dock.current?.getBoundingClientRect();

    if (box === undefined) return;
    event.currentTarget.setPointerCapture(event.pointerId);

    const move = (e: globalThis.PointerEvent) =>
      setDrawerHeight(place, clampHeight(box.bottom - e.clientY, box.height));

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return onPointerDown;
};

interface OpenDrawerProps {
  readonly place: TerminalPlace;
  readonly drawer: Drawer;
  /** The Workspace's folder and name, where a new terminal starts. */
  readonly home: { readonly cwd: string; readonly title: string };
  readonly where: string;
  readonly onHide: () => void;
  readonly dock: React.RefObject<HTMLDivElement | null>;
  /** "panel": its own card (the Editor), so no rule above it and the card's fill. */
  readonly variant?: "drawer" | "panel";
}

export const OpenDrawer = ({
  place,
  drawer,
  home,
  where,
  onHide,
  dock,
  variant = "drawer",
}: OpenDrawerProps) => {
  const tab = activeTab(drawer);
  const onResize = useResize(place, dock);
  const available = dock.current?.getBoundingClientRect().height ?? Number.POSITIVE_INFINITY;

  return (
    <section
      aria-label="Terminal"
      className={cn(
        "relative flex shrink-0 flex-col",
        variant === "drawer" ? "border-hairline bg-panel border-t" : "bg-panel"
      )}
      style={{ height: clampHeight(drawer.height, available) }}
      data-testid="terminal-drawer"
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the terminal"
        onPointerDown={onResize}
        className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize"
      />
      <div className="flex h-9 shrink-0 items-center gap-1 px-1.5" role="tablist">
        {drawer.tabs.map((t) => (
          <TabMenu key={t.key} place={place} drawer={drawer} tab={t} {...home}>
            <Tab
              tab={t}
              active={t.key === tab?.key}
              onSelect={() => activateTab(place, t.key)}
              onClose={() => closeTab(place, t.key)}
            />
          </TabMenu>
        ))}
        <span className="flex-1" />
        <span className="text-code-inline text-text-subtle truncate px-2 font-mono">{where}</span>
        <IconButton
          size="sm"
          label="Hide terminal"
          shortcut={toggleHint()}
          icon={<ChevronDownIcon size={14} />}
          onClick={onHide}
        />
      </div>
      {tab === undefined || tab.terminalId === null ? (
        <div className="flex-1" />
      ) : (
        <SurfaceMenu
          key={`${place.hostKey}/${tab.terminalId}`}
          place={place}
          tab={tab}
          terminalId={tab.terminalId}
        >
          <TerminalSurface hostKey={place.hostKey} terminalId={tab.terminalId} autoFocus={always} />
        </SurfaceMenu>
      )}
      {tab === undefined ? null : (
        <Ended hostKey={place.hostKey} tab={tab} onReopen={() => void reopenTab(place, tab)} />
      )}
    </section>
  );
};

/** One Workspace's terminal: whether it shows, its toggle, and the drawer's parts. */
export const useTerminalDock = (hostKey: string, workspaceId: string, tuckable = false) => {
  const place: TerminalPlace = { hostKey, workspaceId };
  const drawer = useDrawer(drawerKey(hostKey, workspaceId));
  const workspace = useWorkspace(hostKey, workspaceId);
  const homeDir = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.status.host?.homeDir);
  const dock = useRef<HTMLDivElement>(null);
  const cwd = workspace?.path ?? null;
  const shown = tuckable ? showsInOutput(drawer) : showsInEdit(drawer);
  const title = workspace?.name ?? "Terminal";

  const toggle = () => {
    if (cwd !== null) toggleTerminal(place, cwd, title, shown);
  };

  useToggleTarget(toggle);
  useReattach(hostKey);

  const shownCwd = activeTab(drawer)?.cwd ?? cwd ?? "";

  const where =
    homeDir !== undefined && shownCwd.startsWith(homeDir)
      ? `~${shownCwd.slice(homeDir.length)}`
      : shownCwd;

  const drawerProps =
    cwd === null ? null : { place, drawer, home: { cwd, title }, where, onHide: toggle, dock };

  return { dock, shown, toggle, count: drawer.tabs.length, drawerProps };
};

export const TerminalDock = ({
  hostKey,
  workspaceId,
  children,
  tuckable = false,
}: TerminalDockProps) => {
  const enabled = hasClientCapability("terminal");

  const { dock, shown, toggle, count, drawerProps } = useTerminalDock(
    hostKey,
    workspaceId,
    tuckable
  );

  if (!enabled) {
    return (
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        data-host-key={hostKey}
        data-workspace-id={workspaceId}
        data-testid="terminal-dock"
      >
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </div>
    );
  }

  return (
    <div
      ref={dock}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-host-key={hostKey}
      data-workspace-id={workspaceId}
      data-testid="terminal-dock"
    >
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      {drawerProps === null ? null : shown ? (
        <OpenDrawer {...drawerProps} />
      ) : (
        <Strip onToggle={toggle} count={count} />
      )}
    </div>
  );
};

/**
 * The top bar (ADR 0152): every Host's pinned Workspaces as chips in the user's order (the first
 * ten take ⌃1…⌃0), dragged to reorder, then the All list and Hosts, which never scroll away. A
 * Host's Connection State shows inline, never as a modal.
 */
import { Badge, Chip, cn, PinIcon } from "@polaris/ui";
import { type ReactNode, type RefObject, useLayoutEffect, useMemo, useRef } from "react";
import type { HostView } from "../../shared/api.ts";
import {
  type BarHost,
  barHosts,
  type BarWorkspace,
  HostLabel as HostLabelView,
  revealOffset,
  shortcutLabel,
} from "../routes/topBar.ts";
import { EDGE_FADE, markFade } from "./edgeFade.ts";
import { acknowledgeUpgrade, UpgradeHover } from "../features/machines/updates/UpgradeStatus.tsx";
import { HostsButton } from "../features/machines/hostsCard/HostsCard.tsx";
import { slots } from "../app/slots.tsx";
import { useDismissedSessions } from "../features/needs-you/index.ts";
import { AllWorkspaces } from "./AllWorkspaces.tsx";
import { plural } from "./copy.ts";
import { HostBarLabel } from "./HostState.tsx";
import { SummaryGlyph } from "./glyphs.tsx";
import { useApp, useNav, useSelection, useShellActions } from "./hooks.ts";
import { mayMoveOn, useMovedModels, useMoves } from "./moves.ts";
import { HostMenu, MISSING_WORKSPACE, useVisibility, WorkspaceChipMenu } from "./TopBarMenus.tsx";
import { type Drag, type Reorder, useReorder } from "./useReorder.ts";
import { mayPinOn, PIN_LABEL } from "./visibility.ts";

/** ⌃N, only on the first ten chips (Chip takes no undefined shortcut). */
interface ChipShortcut {
  shortcut?: string;
}

const useBar = () => {
  const hosts = useApp((s) => s.hosts);
  const models = useMovedModels(useApp((s) => s.hostModels));
  // Every session dismissed here, Failed ones too, so a chip reads calm where its row does.
  const quiet = useDismissedSessions();
  const collapsed = useNav((s) => s.collapsedHosts);
  const order = useNav((s) => s.hostOrder);
  const { hostKey, workspaceId } = useSelection();

  return useMemo(
    () => barHosts({ hosts, models, quiet, open: { hostKey, workspaceId }, collapsed, order }),
    [hosts, models, quiet, hostKey, workspaceId, collapsed, order]
  );
};

/** Room kept between a revealed chip and the bar's edge. */
const REVEAL_PAD = 16;

/** Scrolls the open chip (`[aria-pressed=true]`) into view in the bar. */
const reveal = (nav: HTMLElement) => {
  const open = nav.querySelector<HTMLElement>('[aria-pressed="true"]');

  if (open === null) return;
  const at = open.getBoundingClientRect().left - nav.getBoundingClientRect().left;
  const view = { start: nav.scrollLeft, size: nav.clientWidth };

  nav.scrollLeft = revealOffset(
    view,
    { start: at + nav.scrollLeft, size: open.offsetWidth },
    REVEAL_PAD
  );
};

/**
 * Reveals the open chip when `key` changes and when the bar is resized (a narrower window),
 * and keeps the edge fade current on scroll, resize and every render (chips come and go).
 */
const useBarScroll = (bar: RefObject<HTMLElement | null>, key: string) => {
  useLayoutEffect(() => {
    const nav = bar.current;

    if (nav === null) return;
    reveal(nav);
    markFade(nav);

    const observer = new ResizeObserver(() => {
      reveal(nav);
      markFade(nav);
    });

    const onScroll = () => markFade(nav);

    observer.observe(nav);
    nav.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      observer.disconnect();
      nav.removeEventListener("scroll", onScroll);
    };
  }, [bar, key]);

  useLayoutEffect(() => {
    if (bar.current !== null) markFade(bar.current);
  });
};

const SCROLLER =
  "relative flex h-full min-w-0 flex-1 [scrollbar-width:none] items-center overflow-x-auto px-4";

/** A Host that isn't connected dims its chips, Needs Attention included (rule/remote-is-normal). */
const dimmed = (host: HostView) => host.status.state !== "connected";

/** What a collapsed Host still shows: its loudest state, how many chips, and who needs you. */
const CollapsedSummary = ({ group }: { readonly group: BarHost }) => (
  <span className="flex items-center gap-1.5 pr-3" data-testid={`collapsed-${group.host.key}`}>
    <SummaryGlyph summary={group.summary} />
    <span className="text-caption text-text-subtle tabular">
      {group.workspaces.filter((w) => !w.hidden).length}
    </span>
    {group.summary.needsYou > 0 ? (
      <Badge tone="needs-you" size="count">
        {group.summary.needsYou}
      </Badge>
    ) : null}
  </span>
);

const collapseTitle = (group: BarHost) =>
  group.collapsed
    ? `Expand ${group.host.label} · ${plural(group.workspaces.filter((w) => !w.hidden).length, "workspace")}`
    : `Collapse ${group.host.label}`;

interface HostLabelProps {
  readonly group: BarHost;
  /** Every Host's key in bar order: what a step left or right moves past. */
  readonly hosts: ReadonlyArray<string>;
}

const HostLabel = ({ group, hosts }: HostLabelProps) => {
  const { host } = group;
  const selection = useSelection();
  const { selectHost, selectWorkspace, toggleHostCollapsed } = useShellActions();
  const moves = useMoves();
  const first = group.workspaces[0];

  const step = {
    at: hosts.indexOf(host.key),
    count: hosts.length,
    to: (to: number) => moves.host(host.key, hosts, to),
  };

  // Its first Workspace, or the Host itself when it has none (the stage to add one).
  const open = (at?: number) => {
    acknowledgeUpgrade(host.key);

    if (first === undefined) selectHost(host.key, at);
    else selectWorkspace({ hostKey: host.key, workspaceId: first.workspace.id }, at);
  };

  // Needs Attention is its own bordered chip (a button); the others are a label to select the Host.
  const attention = () => (
    <HostMenu host={host} step={step}>
      <span className="flex shrink-0" data-host={host.key} data-connection={host.status.state}>
        <HostBarLabel host={host} onOpen={() => open()} />
      </span>
    </HostMenu>
  );

  const button = (props: React.ComponentProps<"button">, summary: boolean) => (
    <UpgradeHover hostKey={host.key}>
      <HostMenu host={host} step={step}>
        <button
          type="button"
          {...props}
          className="hover:bg-fill-hover flex h-[30px] shrink-0 cursor-default items-center rounded-full"
          data-host={host.key}
          data-connection={host.status.state}
        >
          <HostBarLabel host={host} onOpen={() => open()} />
          {summary ? <CollapsedSummary group={group} /> : null}
        </button>
      </HostMenu>
    </UpgradeHover>
  );

  return HostLabelView.$match(group.label, {
    Attention: attention,
    // A Host with Workspaces collapses and expands them; one without opens its stage to add one.
    Toggle: ({ expanded }) =>
      button(
        {
          "aria-expanded": expanded,
          title: collapseTitle(group),
          onClick: () => {
            acknowledgeUpgrade(host.key);
            toggleHostCollapsed(host.key);
          },
        },
        !expanded
      ),
    Select: () =>
      button(
        {
          "aria-pressed": host.key === selection.hostKey && selection.workspaceId === null,
          onClick: (event) => open(event.timeStamp),
        },
        false
      ),
  });
};

const unpinnedTitle = (path: string, open: boolean) =>
  `${path}\nNot pinned · shown while ${open ? "it's open" : "a session here needs you"}`;

const chipTitle = ({ workspace, hidden }: BarWorkspace, open: boolean) => {
  if (workspace.missing) return `${workspace.path}\n${MISSING_WORKSPACE}`;

  return hidden ? unpinnedTitle(workspace.path, open) : workspace.path;
};

/** Every Host is one draggable item in this group; its chips are in a group of its own key. */
const HOSTS = "hosts\u0000";

/** A dragged item lifts over its siblings and lets the pointer through to nothing under it. */
const DRAGGED =
  "data-[dragging]:bg-raised data-[dragging]:shadow-float data-[dragging]:pointer-events-none data-[dragging]:relative data-[dragging]:z-10 data-[dragging]:rounded-full";

/** Where the dragged chip or Host would land. */
const DropLine = ({ drag }: { readonly drag: Drag | null }) =>
  drag === null || drag.line === null ? null : (
    <span
      aria-hidden
      data-testid="drop-line"
      className="bg-starlight pointer-events-none absolute top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full"
      style={{ left: drag.line - 1 }}
    />
  );

interface WorkspaceChipProps {
  readonly host: HostView;
  readonly item: BarWorkspace;
  readonly selected: boolean;
  readonly shortcut: string | undefined;
  /** Its Host's chips on screen, in order: what a step left or right moves past. */
  readonly row: ReadonlyArray<string>;
  readonly press: Reorder["press"];
}

/** An unpinned chip's outline pin: keeps it in the bar. */
const PinChip = ({ item }: { readonly item: BarWorkspace }) => {
  const visibility = useVisibility();
  const { hostKey, workspace } = item;

  return (
    <button
      type="button"
      aria-label={`${PIN_LABEL}: ${workspace.name}`}
      title={PIN_LABEL}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => void visibility.show({ hostKey, workspaceId: workspace.id })}
      className="text-text-subtle hover:text-text-strong hover:bg-fill-hover absolute right-1.5 flex size-5 cursor-default items-center justify-center rounded-full"
    >
      <PinIcon size={14} />
    </button>
  );
};

const WorkspaceChip = ({ host, item, selected, shortcut, row, press }: WorkspaceChipProps) => {
  const { selectWorkspace } = useShellActions();
  const moves = useMoves();
  const { hostKey, workspace, summary } = item;
  const target = { hostKey, workspaceId: workspace.id };
  const movable = mayMoveOn(host);
  const pinnable = item.hidden && mayPinOn(host);
  const at = row.indexOf(workspace.id);
  const extra: ChipShortcut = shortcut === undefined ? {} : { shortcut };

  const step = movable
    ? { at, count: row.length, to: (to: number) => void moves.workspace(target, row, to) }
    : undefined;

  return (
    <span
      data-sort-group={hostKey}
      data-sort-item={workspace.id}
      onPointerDown={movable ? press : undefined}
      className={cn("flex shrink-0 items-center", pinnable && "relative", DRAGGED)}
    >
      <slots.NeedsYouHover hostKey={hostKey} workspaceId={workspace.id}>
        <WorkspaceChipMenu item={item} current={selected} step={step}>
          <Chip
            title={chipTitle(item, selected)}
            // Pills on the ground; the open one is raised (DESIGN.md, Chrome redesign).
            className={cn(
              "h-[30px] rounded-full pr-3 pl-2.5",
              pinnable && "pr-8",
              selected && "bg-raised hover:bg-raised",
              (dimmed(host) || workspace.missing) && "opacity-(--opacity-dimmed)"
            )}
            data-hidden={item.hidden ? "" : undefined}
            data-missing={workspace.missing ? "" : undefined}
            selected={selected}
            needsYou={summary.needsYou}
            {...extra}
            leading={<SummaryGlyph summary={summary} />}
            onClick={(event) => selectWorkspace(target, event.timeStamp)}
          >
            <span className="max-w-60 truncate">{workspace.name}</span>
            {workspace.missing ? (
              <span className="text-caption text-text-subtle">folder not found</span>
            ) : null}
          </Chip>
        </WorkspaceChipMenu>
      </slots.NeedsYouHover>
      {pinnable ? <PinChip item={item} /> : null}
    </span>
  );
};

/** The chips on screen: a collapsed Host keeps only the open one, so you still see where you are. */
const onScreen = (group: BarHost, isOpen: (item: BarWorkspace) => boolean) =>
  group.collapsed ? group.workspaces.filter(isOpen) : group.workspaces;

const WorkspaceBar = ({ bar }: { readonly bar: ReadonlyArray<BarHost> }) => {
  const selection = useSelection();
  const moves = useMoves();
  const nav = useRef<HTMLElement>(null);
  const hosts = bar.map((group) => group.host.key);

  const { drag, press } = useReorder("x", (group, item, visible, to) => {
    if (group === HOSTS) return moves.host(item, visible, to);
    const dragged = bar.flatMap((h) => h.workspaces).find((w) => w.workspace.id === item);

    if (dragged !== undefined)
      void moves.workspace({ hostKey: group, workspaceId: dragged.workspace.id }, visible, to);
  });

  const isOpen = ({ hostKey, workspace }: BarWorkspace) =>
    hostKey === selection.hostKey && workspace.id === selection.workspaceId;

  let index = 0;

  useBarScroll(nav, `${selection.hostKey}:${selection.workspaceId}`);

  return (
    <nav
      ref={nav}
      aria-label="Workspaces"
      data-sort-scroller=""
      className={cn(EDGE_FADE, SCROLLER, "gap-3")}
    >
      {bar.map((group) => {
        const chips = onScreen(group, isOpen);
        const row = chips.map((w) => w.workspace.id);

        return (
          <div
            key={group.host.key}
            data-sort-group={HOSTS}
            data-sort-item={group.host.key}
            className={cn("flex shrink-0 items-center gap-1", DRAGGED)}
          >
            <span className="flex shrink-0" onPointerDown={bar.length > 1 ? press : undefined}>
              <HostLabel group={group} hosts={hosts} />
            </span>
            {chips.map((item) => (
              <WorkspaceChip
                key={item.workspace.id}
                host={group.host}
                item={item}
                selected={isOpen(item)}
                // Unpinned and collapsed chips take no ⌃N, so the others shift onto the visible ones.
                shortcut={item.hidden || group.collapsed ? undefined : shortcutLabel(index++)}
                row={row}
                press={press}
              />
            ))}
          </div>
        );
      })}
      <DropLine drag={drag} />
    </nav>
  );
};

/** All and Hosts stay at the right edge, never scrolled away. */
const Pinned = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex shrink-0 items-center gap-1 pl-2">{children}</div>
);

export const TopBar = () => {
  const bar = useBar();

  if (bar.length === 0) return null;

  return (
    <div className="flex h-11 shrink-0 items-center pr-4 pb-1">
      <WorkspaceBar bar={bar} />
      <Pinned>
        <AllWorkspaces />
        <HostsButton />
      </Pinned>
    </div>
  );
};

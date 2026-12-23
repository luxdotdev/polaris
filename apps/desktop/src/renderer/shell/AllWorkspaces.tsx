/**
 * The All list (ADR 0152): every Workspace on every Host under its Host's name, to open, pin or
 * drag into order. Handles are gone while a search narrows it: a filtered list has no order.
 */
import {
  Badge,
  cn,
  GripIcon,
  Kbd,
  PinIcon,
  PinnedIcon,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SearchIcon,
} from "@polaris/ui";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { commandShortcut } from "../../shared/keymap.ts";
import { useUpgradeCaption } from "../features/machines/updates/UpgradeStatus.tsx";
import { useDismissedSessions } from "../features/needs-you/index.ts";
import {
  type BarHost,
  barHosts,
  type BarWorkspace,
  keyedWorkspaces,
  shortcutLabel,
} from "../routes/topBar.ts";
import { HostStateCaption } from "./HostState.tsx";
import { SummaryGlyph } from "./glyphs.tsx";
import { isSlowLink } from "./hostCopy.ts";
import { useApp, useCommands, useNav, useSelection, useShellActions } from "./hooks.ts";
import { mayMoveOn, useMovedModels, useMoves } from "./moves.ts";
import { useVisibility } from "./TopBarMenus.tsx";
import { type Drag, type Reorder, useReorder } from "./useReorder.ts";
import { mayPinOn, PIN_LABEL, UNPIN_LABEL } from "./visibility.ts";

const HOSTS = "hosts\u0000";

const rowKey = ({ hostKey, workspace }: BarWorkspace) => `${hostKey}/${workspace.id}`;

/** The Hosts with the Workspaces `query` finds by name, path or Host; every one when it's empty. */
const search = (hosts: ReadonlyArray<BarHost>, query: string): ReadonlyArray<BarHost> => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);

  if (words.length === 0) return hosts;

  return hosts.flatMap((group) => {
    const workspaces = group.workspaces.filter(({ workspace }) => {
      const text = `${workspace.name} ${workspace.path} ${group.host.label}`.toLowerCase();

      return words.every((word) => text.includes(word));
    });

    return workspaces.length === 0 ? [] : [{ ...group, workspaces }];
  });
};

const useEveryWorkspace = () => {
  const hosts = useApp((s) => s.hosts);
  const models = useMovedModels(useApp((s) => s.hostModels));
  const quiet = useDismissedSessions();
  const collapsed = useNav((s) => s.collapsedHosts);
  const order = useNav((s) => s.hostOrder);

  return useMemo(
    () => barHosts({ hosts, models, quiet, collapsed, order, all: true }),
    [hosts, models, quiet, collapsed, order]
  );
};

interface GripProps {
  readonly name: string;
  /** The items beside it, in order, and its place among them. */
  readonly at: number;
  readonly count: number;
  readonly press: Reorder["press"];
  readonly onStep: (to: number) => void;
  /** Off while its Host can't take an order (offline, or an older Daemon). */
  readonly disabled?: boolean;
}

const STEPS = new Map([
  ["ArrowUp", -1],
  ["ArrowDown", 1],
]);

/** A drag handle; ↑ and ↓ move the item too, keeping the handle focused. */
const Grip = ({ name, at, count, press, onStep, disabled = false }: GripProps) => {
  const button = useRef<HTMLButtonElement>(null);

  const step = (event: KeyboardEvent) => {
    const by = STEPS.get(event.key);

    if (by === undefined) return;
    event.preventDefault();
    const to = at + by;

    if (to < 0 || to >= count) return;
    onStep(to);
    requestAnimationFrame(() => button.current?.focus());
  };

  return (
    <button
      ref={button}
      type="button"
      aria-label={`Move ${name}`}
      title={disabled ? undefined : "Drag to move, or press ↑ and ↓"}
      disabled={disabled}
      onPointerDown={press}
      onKeyDown={step}
      className="text-text-subtle hover:text-text-strong disabled:text-text-faint flex h-full w-5 shrink-0 cursor-grab touch-none items-center justify-center active:cursor-grabbing disabled:cursor-default"
    >
      <GripIcon size={14} />
    </button>
  );
};

const DRAGGED =
  "data-[dragging]:bg-raised data-[dragging]:shadow-float data-[dragging]:pointer-events-none data-[dragging]:relative data-[dragging]:z-10 data-[dragging]:rounded-row";

interface ListContext {
  readonly searching: boolean;
  readonly active: string | null;
  readonly shortcuts: ReadonlyMap<string, string>;
  readonly press: Reorder["press"];
  readonly onActive: (key: string) => void;
  readonly onOpen: (item: BarWorkspace) => void;
}

const Row = ({
  group,
  item,
  at,
  list,
}: {
  readonly group: BarHost;
  readonly item: BarWorkspace;
  readonly at: number;
  readonly list: ListContext;
}) => {
  const visibility = useVisibility();
  const moves = useMoves();
  const { hostKey, workspace, summary, hidden } = item;
  const target = { hostKey, workspaceId: workspace.id };
  const key = rowKey(item);
  const shortcut = list.shortcuts.get(key);
  const label = hidden ? PIN_LABEL : UNPIN_LABEL;
  const off = group.host.status.state !== "connected";

  return (
    <li
      id={`all-${key}`}
      data-testid="all-workspace"
      data-sort-group={hostKey}
      data-sort-item={workspace.id}
      onPointerMove={() => list.onActive(key)}
      className={cn(
        "rounded-row flex h-8 items-center pr-1.5",
        list.searching ? "pl-2.5" : "pl-6",
        list.active === key && "bg-fill-selected",
        DRAGGED
      )}
    >
      {list.searching ? null : (
        <Grip
          name={workspace.name}
          at={at}
          count={group.workspaces.length}
          press={list.press}
          disabled={!mayMoveOn(group.host)}
          onStep={(to) =>
            void moves.workspace(
              target,
              group.workspaces.map((w) => w.workspace.id),
              to
            )
          }
        />
      )}
      <button
        type="button"
        title={workspace.path}
        onClick={() => list.onOpen(item)}
        className={cn(
          "flex h-full min-w-0 flex-1 cursor-default items-center gap-2 pl-1 text-left",
          (off || workspace.missing) && "opacity-(--opacity-dimmed)"
        )}
      >
        <span className="flex w-3 shrink-0 items-center justify-center">
          <SummaryGlyph summary={summary} />
        </span>
        <span
          className={cn(
            "text-label min-w-0 truncate",
            list.active === key ? "text-text-strong" : "text-text-default"
          )}
        >
          {workspace.name}
        </span>
        {workspace.missing ? (
          <span className="text-caption text-text-subtle shrink-0">folder not found</span>
        ) : null}
        <span className="flex-1" />
        {summary.needsYou > 0 ? (
          <Badge tone="needs-you" size="count" aria-label={`${summary.needsYou} need you`}>
            {summary.needsYou}
          </Badge>
        ) : null}
        {shortcut === undefined ? null : <Kbd variant="plain">{shortcut}</Kbd>}
      </button>
      <button
        type="button"
        aria-pressed={!hidden}
        aria-label={`${label}: ${workspace.name}`}
        title={label}
        disabled={!mayPinOn(group.host)}
        onClick={() => void (hidden ? visibility.show(target) : visibility.hide(target))}
        className={cn(
          "hover:bg-fill-hover rounded-control ml-1 flex size-6 shrink-0 cursor-default items-center justify-center",
          "disabled:opacity-(--opacity-dimmed) disabled:hover:bg-transparent",
          hidden ? "text-text-subtle hover:text-text-strong" : "text-text-strong"
        )}
      >
        {hidden ? <PinIcon size={14} /> : <PinnedIcon size={14} />}
      </button>
    </li>
  );
};

/** The Host's state when it isn't connected, or what its Daemon was upgraded to. */
const HostCaption = ({ host }: Pick<BarHost, "host">) => {
  const upgrade = useUpgradeCaption(host.key);

  if (host.status.state !== "connected" || isSlowLink(host))
    return <HostStateCaption host={host} />;

  return upgrade === null ? null : <span className="text-caption text-text-subtle">{upgrade}</span>;
};

const HostSection = ({
  group,
  hosts,
  list,
}: {
  readonly group: BarHost;
  readonly hosts: ReadonlyArray<string>;
  readonly list: ListContext;
}) => {
  const moves = useMoves();
  const { host, workspaces } = group;

  return (
    <section
      aria-label={host.label}
      data-sort-group={HOSTS}
      data-sort-item={host.key}
      className={cn("border-hairline border-b pt-1 pb-2", DRAGGED)}
    >
      <div className={cn("flex h-9 items-center gap-1.5 pr-3", list.searching ? "pl-2.5" : "pl-1")}>
        {list.searching || hosts.length < 2 ? null : (
          <Grip
            name={host.label}
            at={hosts.indexOf(host.key)}
            count={hosts.length}
            press={list.press}
            onStep={(to) => moves.host(host.key, hosts, to)}
          />
        )}
        <h3
          className={cn(
            "text-caption text-text-default min-w-0 flex-1 truncate font-medium",
            !list.searching && hosts.length < 2 && "pl-1.5"
          )}
        >
          {host.label}
        </h3>
        <HostCaption host={host} />
      </div>
      {workspaces.length === 0 ? (
        <p className="text-caption text-text-subtle pb-1 pl-7">No workspaces yet</p>
      ) : (
        <ul>
          {workspaces.map((item, at) => (
            <Row key={item.workspace.id} group={group} item={item} at={at} list={list} />
          ))}
        </ul>
      )}
    </section>
  );
};

const DropLine = ({ drag }: { readonly drag: Drag | null }) =>
  drag === null || drag.line === null ? null : (
    <span
      aria-hidden
      data-testid="drop-line"
      className={cn(
        "bg-starlight pointer-events-none absolute right-2 h-0.5 rounded-full",
        drag.group === HOSTS ? "left-1" : "left-7"
      )}
      style={{ top: drag.line - 1 }}
    />
  );

const List = ({ onClose }: { readonly onClose: () => void }) => {
  const every = useEveryWorkspace();
  const selection = useSelection();
  const { selectWorkspace } = useShellActions();
  const commands = useCommands();
  const moves = useMoves();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const searching = query.trim() !== "";
  const found = useMemo(() => search(every, query), [every, query]);
  const rows = found.flatMap((group) => group.workspaces);
  const hosts = every.map((group) => group.host.key);

  const shortcuts = useMemo(
    () =>
      new Map(
        keyedWorkspaces(every).flatMap((item, index) => {
          const shortcut = shortcutLabel(index);

          return shortcut === undefined ? [] : [[rowKey(item), shortcut] as const];
        })
      ),
    [every]
  );

  const open = `${selection.hostKey}/${selection.workspaceId}`;
  const has = (key: string | null) => rows.some((item) => rowKey(item) === key);
  // The row under the pointer or the arrow keys; else the first match, or the open Workspace.
  const first = rows[0] === undefined ? null : rowKey(rows[0]);
  const active = has(picked) ? picked : !searching && has(open) ? open : searching ? first : null;

  const { drag, press } = useReorder("y", (group, item, visible, to) => {
    if (group === HOSTS) return moves.host(item, visible, to);
    const dragged = rows.find((w) => w.hostKey === group && w.workspace.id === item);

    if (dragged !== undefined)
      void moves.workspace({ hostKey: group, workspaceId: dragged.workspace.id }, visible, to);
  });

  const onOpen = ({ hostKey, workspace }: BarWorkspace) => {
    onClose();
    selectWorkspace({ hostKey, workspaceId: workspace.id });
  };

  const step = (by: number) => {
    const at = rows.findIndex((item) => rowKey(item) === active);

    const next =
      rows[at === -1 && by < 0 ? rows.length - 1 : (at + by + rows.length) % rows.length];

    if (next === undefined) return;
    setPicked(rowKey(next));
    document.getElementById(`all-${rowKey(next)}`)?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const chosen = rows.find((item) => rowKey(item) === active);

    if (event.key === "ArrowDown") step(1);
    else if (event.key === "ArrowUp") step(-1);
    else if (event.key === "Enter" && chosen !== undefined) onOpen(chosen);
    else return;
    event.preventDefault();
  };

  const list: ListContext = { searching, active, shortcuts, press, onActive: setPicked, onOpen };

  return (
    <>
      <label className="bg-well rounded-row mx-2 mt-2 flex h-9 shrink-0 items-center gap-2.5 px-3">
        <SearchIcon size={14} className="text-text-subtle" />
        <input
          autoFocus
          aria-label="Find a workspace"
          aria-activedescendant={active === null ? undefined : `all-${active}`}
          placeholder="Find a workspace"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPicked(null);
          }}
          onKeyDown={onKeyDown}
          className="text-body text-text-default placeholder:text-text-subtle min-w-0 flex-1 bg-transparent outline-hidden"
        />
      </label>
      <div
        ref={scroller}
        data-sort-scroller=""
        className="relative min-h-0 flex-1 overflow-y-auto px-2"
      >
        {found.map((group) => (
          <HostSection key={group.host.key} group={group} hosts={hosts} list={list} />
        ))}
        {found.length === 0 ? (
          <p className="text-caption text-text-subtle border-hairline border-b px-2.5 py-4">
            No workspace matches “{query.trim()}”
          </p>
        ) : null}
        <DropLine drag={drag} />
      </div>
      <div className="shrink-0 px-2 py-1">
        <button
          type="button"
          data-testid="add-workspace"
          onClick={() => {
            onClose();
            commands.run("workspace.add");
          }}
          className="hover:bg-fill-hover rounded-row flex h-8 w-full cursor-default items-center px-2.5"
        >
          <span className="text-label text-text-default flex-1 text-left">Add workspace…</span>
          <Kbd variant="plain">{commandShortcut("workspace.add")}</Kbd>
        </button>
      </div>
    </>
  );
};

/** "All 13" beside Hosts, and its list. */
export const AllWorkspaces = () => {
  const count = useApp((s) =>
    s.hosts.reduce((sum, { key }) => sum + (s.hostModels[key]?.workspaces.size ?? 0), 0)
  );

  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="all-workspaces-trigger"
          aria-label={`All workspaces, ${count}`}
          className="hover:bg-fill-hover data-[state=open]:bg-raised flex h-[30px] shrink-0 cursor-default items-center gap-2 rounded-full px-3"
        >
          <span className="text-label font-regular text-text-subtle">All</span>
          <span className="text-caption text-text-subtle tabular">{count}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        data-testid="all-workspaces"
        aria-label="All workspaces"
        className="flex max-h-[min(var(--radix-popover-content-available-height),720px)] w-[400px] flex-col overflow-hidden p-0"
      >
        <List onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
};

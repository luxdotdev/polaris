/**
 * The explorer (Paper X-I, DESIGN.md Chrome redesign → Editor): 270px on the ground. The
 * Workspace header, Files / Changes, the tree, "Agents in {workspace}", and the
 * jump hint with the Workspace's counts.
 */
import type { Workspace } from "@polaris/protocol";
import {
  ChevronLeftIcon,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  Kbd,
  PlusIcon,
  SegmentedControl,
} from "@polaris/ui";
import { useEffect, useMemo } from "react";
import type { HostView } from "../../../../../shared/api.ts";
import { homePath, plural } from "../../../../shell/copy.ts";
import { useApp, useShellActions } from "../../../../shell/hooks.ts";
import { activeSessions } from "../../../../routes/topBar.ts";
import { type Place, startDraft } from "../data/actions.ts";
import { type ExplorerView, patchExplorer } from "../data/store.ts";
import { useExplorer } from "../data/useExplorer.ts";
import { openFile, setAgentEdits, setAgentFiles, useEditorTabs } from "../../index.ts";
import { selectedPath, useChangeOpener, useShownDiff } from "../../diff/index.ts";
import { ChangesView, changesViewOf } from "../model/changesView.ts";
import { basename } from "../model/paths.ts";
import { stageLists } from "../model/stage.ts";
import { AgentsIn } from "./AgentsIn.tsx";
import { ChangesList, ChangesNote } from "./ChangesList.tsx";
import { GitPanel } from "./GitPanel.tsx";
import { SyncBar } from "./SyncBar.tsx";
import { useSync } from "./useSync.ts";
import { Tree } from "./Tree.tsx";
import { SidebarTop, WorkspaceHeader } from "../../../../shell/sidebar/WorkspaceHeader.tsx";

export interface ExplorerProps {
  readonly host: HostView;
  readonly workspace: Workspace;
}

const canManage = (host: HostView) =>
  host.status.state === "connected" && host.status.capabilities.includes("files.manage");

interface HeaderProps {
  readonly host: HostView;
  readonly workspace: Workspace;
  readonly place: Place;
  readonly override: boolean;
}

const Header = ({ host, workspace, place, override }: HeaderProps) => (
  <div className="flex min-w-0 flex-col gap-0.5">
    <WorkspaceHeader
      name={workspace.name}
      // A checkout's own folder name is what tells it apart; its full path is the tooltip.
      caption={`${host.label} · ${override ? basename(place.root) : homePath(place.root, host.status.host?.homeDir ?? null)}`}
      captionTitle={place.root}
      captionTestId="explorer-where"
      actions={
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              label="New file or folder"
              size="sm"
              disabled={!canManage(host)}
              icon={<PlusIcon size={16} />}
              className="text-text-subtle -mr-1.5"
              data-testid="explorer-new"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() =>
                startDraft(place.key, { kind: "create", dir: place.root, entry: "file" })
              }
            >
              New file
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                startDraft(place.key, { kind: "create", dir: place.root, entry: "directory" })
              }
            >
              New folder
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      }
    />
    {override ? (
      <button
        type="button"
        data-testid="explorer-back"
        onClick={() => patchExplorer(place.key, () => ({ root: null }))}
        className="text-caption text-text-subtle hover:text-text-default flex cursor-default items-center gap-1 self-start"
      >
        <ChevronLeftIcon size={12} />
        Back to {basename(workspace.path)}
      </button>
    ) : null}
  </div>
);

const Footer = ({ host, workspace }: ExplorerProps) => {
  const { openJump } = useShellActions();
  const model = useApp((s) => s.hostModels[host.key]);
  const sessions = model === undefined ? 0 : activeSessions(model, workspace.id).length;

  const worktrees =
    model === undefined
      ? 0
      : [...model.worktrees.values()].filter((w) => w.workspaceId === workspace.id && !w.isMain)
          .length;

  const counts = [
    sessions > 0 ? plural(sessions, "agent") : null,
    worktrees > 0 ? plural(worktrees, "worktree") : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");

  return (
    <div className="border-hairline px-panel flex h-10 shrink-0 items-center gap-2 border-t">
      <button type="button" onClick={openJump} className="flex cursor-default items-center gap-2">
        <Kbd>K</Kbd>
        <span className="text-caption text-text-subtle">Go anywhere</span>
      </button>
      <span className="flex-1" />
      <span className="text-caption text-text-subtle min-w-0 truncate">{counts}</span>
    </div>
  );
};

export const Explorer = ({ host, workspace }: ExplorerProps) => {
  const data = useExplorer(host.key, workspace.id, workspace.path);
  const tabs = useEditorTabs(host.key, workspace.id);

  const place: Place = {
    key: data.key,
    hostKey: host.key,
    workspaceId: workspace.id,
    root: data.root,
  };

  const input = {
    view: data.state.view,
    gitWrite: host.status.capabilities.includes("git.write"),
    git: data.state.git,
    gitFailure: data.state.gitFailure,
    changed: data.changes.length,
  };

  const view = changesViewOf(input);

  const facts = data.state.git === null || data.state.git === "none" ? null : data.state.git;

  // The commit panel's Staged and Changes; its paths are what the badge counts.
  const lists = useMemo(
    () =>
      facts === null ? null : stageLists(facts.toplevel, data.root, facts.entries, data.agents),
    [facts, data.root, data.agents]
  );

  // The badge counts the rows the Changes tab shows, whichever tab is open.
  const changed =
    ChangesView.$is("Commit")(changesViewOf({ ...input, view: "changes" })) && lists !== null
      ? new Set([...lists.staged, ...lists.unstaged].map((row) => row.path)).size
      : data.changes.length;

  // The tabs' dither and the Working strip (E3) both follow the agents' file changes.
  useEffect(() => {
    setAgentFiles(host.key, workspace.id, data.agents.editing);
    setAgentEdits(host.key, workspace.id, data.agents.edits);
  }, [host.key, workspace.id, data.agents]);

  const open = (path: string, pin: boolean) =>
    openFile({ hostKey: host.key, workspaceId: workspace.id, path, preview: !pin });

  const openChanges = useChangeOpener(place, data.state.git, open);
  const shownDiff = useShownDiff(host.key, workspace.id);
  const sync = useSync(place, host, data.state.git);

  return (
    <aside
      aria-label="Explorer"
      data-testid="explorer"
      className="flex min-h-0 w-[270px] flex-1 flex-col"
    >
      {/* E1's 12px at calm, stepping with the panel padding (rule/density-through-tokens). */}
      <SidebarTop className="pb-[calc(var(--spacing-panel)*0.75)]">
        <Header
          host={host}
          workspace={workspace}
          place={place}
          override={data.state.root !== null}
        />
        <SegmentedControl<ExplorerView>
          aria-label="Files or changes"
          variant="fill"
          value={data.state.view}
          onValueChange={(view) => patchExplorer(data.key, () => ({ view }))}
          options={[
            { value: "files", label: "Files" },
            {
              value: "changes",
              label: "Changes",
              badge:
                changed === 0 ? undefined : (
                  <span className="text-micro text-text-subtle font-normal tabular-nums">
                    {changed}
                  </span>
                ),
            },
          ]}
        />
      </SidebarTop>
      {/* Reconnecting or offline: the last known tree, dimmed (rule/remote-is-normal). */}
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col",
          host.status.state !== "connected" && "opacity-(--opacity-dimmed)"
        )}
      >
        {data.state.view === "changes" && sync !== null ? <SyncBar controls={sync} /> : null}
        {ChangesView.$match(view, {
          Files: () => (
            <Tree
              place={place}
              rows={data.rows}
              draft={data.state.draft}
              focused={data.state.focused}
              tabs={tabs}
              hostLabel={host.label}
              canManage={canManage(host)}
              onOpen={open}
            />
          ),
          Reading: () => <ChangesNote text="Reading changes…" />,
          Unreadable: ({ message }) => (
            <ChangesNote text={`Couldn't read git status: ${message}`} />
          ),
          NotRepository: () => <ChangesNote text="This folder isn't a git repository." />,
          ReadOnly: ({ empty }) =>
            empty ? (
              <ChangesNote text="No changes since the last commit." />
            ) : (
              <ChangesList
                rows={data.changes}
                active={selectedPath("head", shownDiff, tabs.active)}
                onOpen={open}
                onOpenChanges={
                  openChanges === null ? null : (path, pin) => openChanges("head", path, pin)
                }
              />
            ),
          Commit: ({ git }) => (
            <GitPanel
              place={place}
              git={git}
              lists={lists ?? { staged: [], unstaged: [] }}
              tabs={tabs}
              hostLabel={host.label}
              onOpen={open}
              onOpenChanges={openChanges}
              shownDiff={shownDiff}
            />
          ),
        })}
      </div>
      <AgentsIn hostKey={host.key} workspaceId={workspace.id} name={workspace.name} />
      <Footer host={host} workspace={workspace} />
    </aside>
  );
};

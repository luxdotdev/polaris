/**
 * Pinning a Workspace to the top bar, and unpinning it (docs/adr/0152). Unpinning deletes nothing:
 * it sets the Workspace's `hidden` flag on its Host, which every Client shares. The right-click
 * menus, the All list, the Command Palette and the toast's Undo all go through here.
 */
import type { Command, Workspace } from "@polaris/protocol";
import { PixelFolderIcon, showToast, type ShowToastOptions } from "@polaris/ui";
import { createElement } from "react";
import type { HostView } from "../../shared/api.ts";
import { Commands } from "../commands.ts";
import { mayDispatchKind } from "../features/session/deviceGrants.ts";
import type { ContributedCommand, FollowUp, FollowUpChoice } from "../routes/commands.ts";
import type { Navigation, WorkspaceTarget } from "../routes/navigation.ts";
import {
  type BarHost,
  barHosts,
  barWorkspaces,
  hiddenWorkspaces,
  isRegistered,
  shownWorkspaces,
} from "../routes/topBar.ts";
import type { AppState } from "../store/store.ts";

export const PIN_LABEL = "Pin to top bar";

export const UNPIN_LABEL = "Unpin from top bar";

export const hideCommand = (target: WorkspaceTarget, hidden: boolean): Command =>
  Commands.SetWorkspaceHidden({ workspaceId: target.workspaceId, hidden });

/** Pinning and unpinning are Workspace edits this Client may send: never a Linked Device's (ENG-1705). */
export const mayChangeVisibility = (): boolean => mayDispatchKind("SetWorkspaceHidden");

/** The Host answers for its pins, so they wait until it is connected again. */
export const mayPinOn = (host: HostView): boolean =>
  host.status.state === "connected" && mayChangeVisibility();

/** What to open when `target`, the open Workspace, is unpinned: the next chip, else the one before. */
export const afterHiding = (
  bar: ReadonlyArray<BarHost>,
  target: WorkspaceTarget
): WorkspaceTarget | null => {
  const chips = barWorkspaces(bar);

  const at = chips.findIndex(
    (w) => w.hostKey === target.hostKey && w.workspace.id === target.workspaceId
  );

  const next = at === -1 ? undefined : (chips[at + 1] ?? chips[at - 1]);

  return next === undefined ? null : { hostKey: next.hostKey, workspaceId: next.workspace.id };
};

export interface VisibilityInput {
  readonly app: () => AppState;
  readonly navigation: Navigation;
  /** Dispatches `command` to the Host and toasts a refusal under `title`; true when accepted. */
  readonly send: (hostKey: string, command: Command, title: string) => Promise<boolean>;
  readonly notify?: (toast: ShowToastOptions) => void;
}

export interface Visibility {
  readonly hide: (target: WorkspaceTarget) => Promise<boolean>;
  readonly show: (target: WorkspaceTarget) => Promise<boolean>;
}

const workspaceOf = (app: AppState, target: WorkspaceTarget): Workspace | undefined =>
  app.hostModels[target.hostKey]?.workspaces.get(target.workspaceId);

const hostLabel = (app: AppState, hostKey: string) =>
  app.hosts.find((h) => h.key === hostKey)?.label ?? hostKey;

export const createVisibility = ({
  app,
  navigation,
  send,
  notify = showToast,
}: VisibilityInput): Visibility => {
  const { actions } = navigation;

  const isOpen = (target: WorkspaceTarget) => {
    const { hostKey, workspaceId } = navigation.current();

    return hostKey === target.hostKey && workspaceId === target.workspaceId;
  };

  // The open Workspace hands the view to its neighbour first, so nothing jumps after the event.
  const leave = (target: WorkspaceTarget) => {
    const state = app();
    const order = navigation.store.getState().hostOrder;

    const next = afterHiding(
      barHosts({ hosts: state.hosts, models: state.hostModels, order }),
      target
    );

    if (next === null) actions.selectHost(target.hostKey);
    else actions.selectWorkspace(next);
  };

  const show = async (target: WorkspaceTarget) =>
    mayChangeVisibility() &&
    send(target.hostKey, hideCommand(target, false), "Couldn't pin the workspace");

  // Refused before leaving, so a Client that can't unpin stays where it is.
  const hide = async (target: WorkspaceTarget) => {
    const state = app();
    const workspace = workspaceOf(state, target);

    if (workspace === undefined || workspace.hidden || !mayChangeVisibility()) return false;
    const wasOpen = isOpen(target);

    if (wasOpen) leave(target);

    const ok = await send(
      target.hostKey,
      hideCommand(target, true),
      "Couldn't unpin the workspace"
    );

    if (!ok) return false;

    notify({
      source: "starlight",
      icon: createElement(PixelFolderIcon, { size: 16 }),
      title: `Unpinned ${workspace.name}`,
      message: "It's still in All, and nothing was deleted.",
      action: {
        label: "Undo",
        onAction: () => {
          void show(target);

          if (wasOpen) actions.selectWorkspace(target);
        },
      },
    });

    return true;
  };

  return { hide, show };
};

interface Listed {
  readonly hostKey: string;
  readonly workspace: Workspace;
}

const everyHost = (
  app: AppState,
  order: ReadonlyArray<string>,
  pick: (state: AppState, hostKey: string) => ReadonlyArray<Workspace>
) =>
  barHosts({ hosts: app.hosts, models: {}, order }).flatMap(({ host }): ReadonlyArray<Listed> =>
    pick(app, host.key).map((workspace) => ({ hostKey: host.key, workspace }))
  );

const shownOn = (app: AppState, hostKey: string) => {
  const model = app.hostModels[hostKey];

  return model === undefined ? [] : shownWorkspaces(model);
};

const hiddenOn = (app: AppState, hostKey: string) => {
  const model = app.hostModels[hostKey];

  return model === undefined ? [] : hiddenWorkspaces(model);
};

const choice =
  (app: AppState, act: (target: WorkspaceTarget) => void) =>
  ({ hostKey, workspace }: Listed): FollowUpChoice => ({
    id: `${hostKey}\u0000${workspace.id}`,
    title: workspace.name,
    detail: app.hosts.length > 1 ? hostLabel(app, hostKey) : workspace.path,
    run: () => act({ hostKey, workspaceId: workspace.id }),
  });

export const hideFollowUp = (
  app: AppState,
  order: ReadonlyArray<string>,
  hide: (target: WorkspaceTarget) => void
): FollowUp => ({
  title: "Unpin which workspace from the top bar?",
  note: "Its sessions, worktrees and terminals stay, and All still lists it.",
  choices: everyHost(app, order, shownOn).map(choice(app, hide)),
});

export const showFollowUp = (
  app: AppState,
  order: ReadonlyArray<string>,
  show: (target: WorkspaceTarget) => void
): FollowUp => ({
  title: "Pin which workspace to the top bar?",
  choices: everyHost(app, order, hiddenOn).map(choice(app, show)),
});

export interface WorkspaceCommandsInput extends VisibilityInput {
  readonly visibility?: Visibility;
}

/** The palette's commands (contributed: no shortcut or menu). */
export const workspaceCommands = (
  input: WorkspaceCommandsInput
): ReadonlyArray<ContributedCommand> => {
  const { app, navigation } = input;
  const visibility = input.visibility ?? createVisibility(input);

  const open = (): WorkspaceTarget | null => {
    const { hostKey, workspaceId } = navigation.current();

    return hostKey === null ||
      workspaceId === null ||
      !isRegistered(app().hostModels, hostKey, workspaceId)
      ? null
      : { hostKey, workspaceId };
  };

  const openHidden = () => {
    const target = open();

    return target === null ? null : (workspaceOf(app(), target)?.hidden ?? null);
  };

  const order = () => navigation.store.getState().hostOrder;
  const keywords = ["hide", "remove", "close", "declutter"];

  return [
    {
      id: "workspace.hide",
      title: "Unpin {workspace} from the top bar",
      palette: { group: "workspace", keywords },
      when: "workspace",
      handler: {
        run: () => {
          const target = open();

          if (target !== null) void visibility.hide(target);
        },
        enabled: () => mayChangeVisibility() && openHidden() === false,
      },
    },
    {
      id: "workspace.show",
      title: "Pin {workspace} to the top bar",
      palette: { group: "workspace", keywords: ["show", "unhide", "restore", "hidden"] },
      when: "workspace",
      handler: {
        run: () => {
          const target = open();

          if (target !== null) void visibility.show(target);
        },
        enabled: () => mayChangeVisibility() && openHidden() === true,
      },
    },
    {
      id: "workspace.hideOther",
      title: "Unpin a workspace from the top bar…",
      palette: { group: "app", keywords, followUp: true },
      handler: {
        followUp: () => hideFollowUp(app(), order(), (t) => void visibility.hide(t)),
        enabled: () => mayChangeVisibility() && everyHost(app(), order(), shownOn).length > 0,
      },
    },
    {
      id: "workspace.showHidden",
      title: "Pin a workspace to the top bar…",
      palette: {
        group: "app",
        keywords: ["show", "unhide", "restore", "hidden"],
        followUp: true,
      },
      handler: {
        followUp: () => showFollowUp(app(), order(), (t) => void visibility.show(t)),
        enabled: () => mayChangeVisibility() && everyHost(app(), order(), hiddenOn).length > 0,
      },
    },
  ];
};

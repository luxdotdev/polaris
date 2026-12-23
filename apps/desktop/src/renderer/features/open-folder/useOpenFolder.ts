/** Opening a folder from the dialog: it becomes a Workspace on its Host, which is then selected. */
import { PixelAlertIcon, showToast } from "@polaris/ui";
import { createElement, useMemo } from "react";
import type { HostView } from "../../../shared/api.ts";
import { startsNewSession, stageOf } from "../../routes/stage.ts";
import { barHosts } from "../../routes/topBar.ts";
import { useApp, useConnection, useNav, useSelection, useShellActions } from "../../shell/hooks.ts";
import { polaris } from "../bridge.ts";
import { createShowFolder } from "../onboarding/ensureWorkspace.ts";
import { createOpenings, type Opened, type OpeningClient, useOpening } from "./opening.ts";
import { rememberFolder } from "./recent.ts";

/** Every Host in the top bar's order. */
export const useDialogHosts = (): ReadonlyArray<HostView> => {
  const hosts = useApp((s) => s.hosts);

  const order = useNav((s) => s.hostOrder);

  return useMemo(() => barHosts({ hosts, models: {}, order }).map((h) => h.host), [hosts, order]);
};

/** The made folder isn't a repository with a commit yet: worktrees need one. */
const noRepository = ({ message }: { readonly message: string }) =>
  showToast({
    source: "starlight",
    icon: createElement(PixelAlertIcon, { size: 16 }),
    title: "No first commit yet",
    message: `${message}. New worktrees need one.`,
  });

/** The dialog's opens, one at a time. */
export const openings = createOpenings(noRepository);

const ipcClient = (show: ReturnType<typeof createShowFolder>): OpeningClient => ({
  pick: async () => {
    const picked = await polaris().request("dialog.pickFolder", {});

    return picked.ok ? picked.value.path : null;
  },
  make: async (hostKey, path) => {
    const made = await polaris().request("files.create", { hostKey, path, kind: "directory" });

    return made.ok ? null : made.error.message;
  },
  init: async (hostKey, path) => {
    const repo = await polaris().request("git.init", { hostKey, path });

    if (!repo.ok) return `git init failed in ${path}: ${repo.error.message}`;

    return repo.value.head === null ? (repo.value.note ?? "git refused it") : null;
  },
  show: async (hostKey, path, origin) => {
    const shown = await show(hostKey, path, null, origin);

    return shown.ok ? { workspaceId: shown.workspaceId } : { error: shown.reason };
  },
});

export const useOpenFolder = (host: HostView) => {
  const { store } = useConnection();
  const { selectWorkspace, startNewSessionIn, closeFolder } = useShellActions();
  // From the new-session page's "Open folder…", the session moves there; else it is selected.
  const starting = startsNewSession(stageOf(useSelection()));
  const view = useOpening(openings, host.key);

  const client = ipcClient(createShowFolder({ api: polaris(), store }));

  const land = (opened: Opened | null) => {
    if (opened === null) return;
    rememberFolder(opened.hostKey, opened.path);
    closeFolder();

    if (starting) startNewSessionIn(opened.hostKey, opened.workspaceId);
    else selectWorkspace({ hostKey: opened.hostKey, workspaceId: opened.workspaceId });
  };

  const path = async (at: string) => land(await openings.open(client, host.key, at));

  /** Makes the folder on the Host (its parent is the folder listed), a repository where it can, then opens it. */
  const create = async (at: string) =>
    land(
      await openings.create(client, host.key, at, host.status.capabilities.includes("git.init"))
    );

  const finder = async () => land(await openings.pick(client, host.key));

  return {
    open: { path, create, finder },
    busy: view.busy,
    error: view.error,
    edit: openings.edit,
  };
};

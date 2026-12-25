/**
 * Settings → About's Developer Mode (ENG-709): the switch as the release app and Polaris Dev
 * show it, and each Host's Polaris Workspace with how it was found.
 */
import type { DeveloperMode, WorkspaceId } from "@polaris/protocol";
import type { HostView, Plain } from "../../../../shared/api.ts";

/** What a Host told us, or why it couldn't. */
export type HostDeveloperMode =
  | { readonly kind: "mode"; readonly mode: Plain<DeveloperMode> }
  | { readonly kind: "older-daemon" }
  | { readonly kind: "failed" };

export interface DeveloperModeSwitch {
  readonly checked: boolean;
  readonly locked: boolean;
  readonly caption: string;
}

/** Polaris Dev shows it on and locked: its leases turn it on, and the setting is left alone. */
export const developerModeSwitch = (
  enabled: boolean,
  developmentBuild: boolean
): DeveloperModeSwitch => {
  if (developmentBuild)
    return {
      checked: true,
      locked: true,
      caption: "On in Polaris Dev, on every host it connects to; the setting stays as it is",
    };

  return {
    checked: enabled,
    locked: false,
    caption: enabled
      ? "Polaris records its own traces and shows its daemon sources on all hosts"
      : "For building Polaris itself: records its own traces and shows its daemon sources",
  };
};

/** The select's value for "find by git remote". */
export const BY_REMOTE = "remote";

/** The select's value for no Polaris Workspace (ENG-1402). */
export const NO_WORKSPACE = "off";

/** The select's value while the chosen Workspace is gone from the Host; not a choice to make. */
export const REMOVED = "removed";

export interface PolarisWorkspaceRow {
  readonly hostKey: string;
  readonly fact: string;
  /** The chosen Workspace, BY_REMOTE, NO_WORKSPACE or REMOVED; null when the Host can't say. */
  readonly value: string | null;
  /** The Host's Daemon can turn the Polaris Workspace off. */
  readonly canTurnOff: boolean;
}

const workspaceName = (
  names: ReadonlyMap<string, string>,
  mode: Plain<DeveloperMode>
): string | null =>
  mode.polarisWorkspaceId === null
    ? null
    : (names.get(mode.polarisWorkspaceId) ?? mode.polarisWorkspaceId);

const factOf = (names: ReadonlyMap<string, string>, mode: Plain<DeveloperMode>) => {
  if (mode.polarisWorkspaceSetting === "off") return "No workspace is treated as Polaris's own";

  const name = workspaceName(names, mode);

  if (name === null)
    return mode.polarisWorkspaceSetting === "chosen"
      ? "The chosen workspace isn't on this host now"
      : "No Polaris workspace found";

  return mode.polarisWorkspaceSource === "override"
    ? `${name} · chosen`
    : `${name} · by git remote`;
};

const valueOf = (mode: Plain<DeveloperMode>): string => {
  if (mode.polarisWorkspaceSetting === "off") return NO_WORKSPACE;

  if (mode.polarisWorkspaceSource === "override" && mode.polarisWorkspaceId !== null)
    return mode.polarisWorkspaceId;

  return mode.polarisWorkspaceSetting === "chosen" ? REMOVED : BY_REMOTE;
};

/** What a pick in the select asks the Host for; null for the one that isn't a choice. */
export const workspaceChoice = (
  value: string,
  workspaces: ReadonlyArray<{ readonly id: WorkspaceId }>
): { readonly workspaceId: WorkspaceId | null; readonly off?: true } | null => {
  if (value === BY_REMOTE) return { workspaceId: null };

  if (value === NO_WORKSPACE) return { workspaceId: null, off: true };
  const picked = workspaces.find((w) => w.id === value);

  return picked === undefined ? null : { workspaceId: picked.id };
};

/** One row per connected Host: its Polaris Workspace, or why it has none. */
export const polarisWorkspaceRow = (
  host: Pick<HostView, "key">,
  state: HostDeveloperMode | undefined,
  names: ReadonlyMap<string, string>
): PolarisWorkspaceRow => {
  const unread = (fact: string) => ({ hostKey: host.key, fact, value: null, canTurnOff: false });

  if (state === undefined) return unread("Reading…");

  if (state.kind === "older-daemon") return unread("Needs a newer daemon");

  if (state.kind === "failed") return unread("Couldn't read developer mode");

  return {
    hostKey: host.key,
    fact: factOf(names, state.mode),
    value: valueOf(state.mode),
    canTurnOff: state.mode.polarisWorkspaceSetting !== undefined,
  };
};

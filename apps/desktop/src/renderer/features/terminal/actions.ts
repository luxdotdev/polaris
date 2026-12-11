/**
 * What the drawer does: open the Workspace's shell, run a command in a new
 * tab (a Harness's terminal UI, a sign-in), reopen an ended one in the same
 * cwd, and close tabs. Other features call `runInTerminal` and `toggleTerminal`.
 */
import type { TerminalId } from "@polaris/protocol";
import { createLatest } from "@polaris/view-state";
import { showRefusal } from "../session/dispatch.ts";
import { polaris } from "../bridge.ts";
import {
  holdsProcess,
  patchTab,
  putTab,
  removeTab,
  SHELL_TAB,
  tabOf,
  type TerminalTab,
} from "./model/tabs.ts";
import { baseName } from "./model/launch.ts";
import { loaded } from "./loaded.ts";
import { drawerKey, getDrawer, isTerminalShown, updateDrawer } from "./store.ts";

/** Opens at a size the first fit corrects straight away. */
const INITIAL = { cols: 100, rows: 24 };

export interface TerminalPlace {
  readonly hostKey: string;
  readonly workspaceId: string;
}

export interface TerminalRun {
  /** Also the tab's identity: running again with the same key replaces that tab. */
  readonly key: string;
  readonly title: string;
  readonly cwd: string;
  readonly argv: ReadonlyArray<string> | null;
  readonly sessionId?: string | null;
}

/** One current `terminal.open` per tab: a reopen supersedes it, a close cancels it. */
const opens = createLatest<string>();

const slotOf = (drawer: string, tabKey: string) => `${drawer}\u0000${tabKey}`;

const closeOnHost = (hostKey: string, terminalId: string) =>
  // SAFETY: terminal ids come from `terminal.open` answers, persisted as strings.
  void polaris().request("terminal.close", { hostKey, terminalId: terminalId as TerminalId });

const closeProcess = (hostKey: string, tab: TerminalTab) => {
  if (tab.terminalId === null) return;
  loaded.runtime?.disposeTerminal(hostKey, tab.terminalId);

  if (holdsProcess(tab)) closeOnHost(hostKey, tab.terminalId);
};

/** Opens a terminal running `run` in a tab (replacing an ended tab with its key) and shows the drawer. */
export const runInTerminal = async (
  place: TerminalPlace,
  run: TerminalRun
): Promise<string | null> => {
  const key = drawerKey(place.hostKey, place.workspaceId);
  const previous = tabOf(getDrawer(key), run.key);

  if (previous !== undefined) closeProcess(place.hostKey, previous);
  const ticket = opens.begin(slotOf(key, run.key));

  updateDrawer(key, (d) =>
    putTab(d, {
      key: run.key,
      title: run.title,
      cwd: run.cwd,
      argv: run.argv,
      sessionId: run.sessionId ?? null,
      terminalId: null,
      status: { kind: "opening" },
    })
  );

  const result = await polaris().request("terminal.open", {
    hostKey: place.hostKey,
    cwd: run.cwd,
    argv: run.argv === null ? null : [...run.argv],
    ...INITIAL,
  });

  // Its tab closed or ran again meanwhile: the terminal it opened has no tab to show in.
  if (!opens.isCurrent(ticket)) {
    if (result.ok) closeOnHost(place.hostKey, result.value.terminalId);

    return null;
  }

  if (!result.ok) {
    updateDrawer(key, (d) =>
      patchTab(d, run.key, { status: { kind: "failed", message: result.error.message } })
    );
    showRefusal("Couldn't open a terminal", result.error);

    return null;
  }

  updateDrawer(key, (d) =>
    patchTab(d, run.key, { terminalId: result.value.terminalId, status: { kind: "live" } })
  );

  return result.value.terminalId;
};

/** Runs the tab's command again in its cwd. */
export const reopenTab = (place: TerminalPlace, tab: TerminalTab) =>
  runInTerminal(place, { ...tab, sessionId: tab.sessionId });

export const openShell = (place: TerminalPlace, cwd: string, title: string) =>
  runInTerminal(place, { key: SHELL_TAB, title, cwd, argv: null });

/**
 * "Open in terminal": a new shell tab in `cwd`, titled by its folder, and the
 * drawer shown in whichever mode is on screen (both mount the same drawer).
 */
export const openTerminalIn = (place: TerminalPlace, cwd: string) =>
  runInTerminal(place, {
    key: `shell:${crypto.randomUUID()}`,
    title: baseName(cwd),
    cwd,
    argv: null,
  });

export const closeTab = (place: TerminalPlace, tabKey: string) => {
  const key = drawerKey(place.hostKey, place.workspaceId);
  const tab = tabOf(getDrawer(key), tabKey);

  if (tab !== undefined) closeProcess(place.hostKey, tab);
  opens.cancel(slotOf(key, tabKey));
  updateDrawer(key, (d) => removeTab(d, tabKey));
};

export const activateTab = (place: TerminalPlace, tabKey: string) =>
  updateDrawer(drawerKey(place.hostKey, place.workspaceId), (d) => ({ ...d, active: tabKey }));

export const setDrawerHeight = (place: TerminalPlace, height: number) =>
  updateDrawer(drawerKey(place.hostKey, place.workspaceId), (d) => ({ ...d, height }));

/**
 * Orchestrate collapsed Output over the open drawer: it shows as the strip
 * there and stays open in Edit; its terminals keep running. Output no longer stays for it.
 */
export const tuckTerminal = (place: TerminalPlace) =>
  updateDrawer(drawerKey(place.hostKey, place.workspaceId), (d) => {
    const tuck = d.open && d.tucked !== true;

    if (!tuck && d.keepsOutput !== true) return d;

    return { ...d, tucked: tuck || d.tucked === true, keepsOutput: false };
  });

/**
 * Shows or hides the drawer; showing an empty one opens the Workspace's shell
 * in `cwd`. `shownHere` is whether the mounted drawer is showing (a tucked one isn't).
 */
export const toggleTerminal = (
  place: TerminalPlace,
  cwd: string,
  title: string,
  shownHere = isTerminalShown(place.hostKey, place.workspaceId)
) => {
  const key = drawerKey(place.hostKey, place.workspaceId);

  if (shownHere) {
    updateDrawer(key, (d) => ({ ...d, open: false, tucked: false }));

    return;
  }

  if (getDrawer(key).tabs.length === 0) void openShell(place, cwd, title);
  else updateDrawer(key, (d) => ({ ...d, open: true, tucked: false }));
};

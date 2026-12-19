/** Desktop App Update state comes from main; no renderer polling or success toast. */
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { type PolarisApi, resolveClientCapabilities, type Result } from "../../../../shared/api.ts";
import type { AppUpdateChannel, AppUpdateView } from "../../../../shared/appUpdates.ts";
import { polaris } from "../../bridge.ts";

interface UpdatesState {
  readonly view: AppUpdateView | null;
  readonly problem: string | null;
  readonly changing: boolean;
}

export const updatesStore = createStore<UpdatesState>(() => ({
  view: null,
  problem: null,
  changing: false,
}));

export const useUpdates = <A>(select: (state: UpdatesState) => A): A =>
  useStore(updatesStore, select);

let revision = 0;

/** How long "Checking for updates…" stays up before its answer replaces it. */
export const CHECKING_SHOWN_MS = 1000;

let checkingSince = 0;

let held: ReturnType<typeof setTimeout> | null = null;

/** Shows `view`; a check's answer waits until the checking row has had its time, so a fast check is seen. */
const show = (view: AppUpdateView) => {
  if (held !== null) clearTimeout(held);
  held = null;
  const shown = updatesStore.getState().view;
  const answering = shown?.phase === "checking" && view.phase !== "checking";
  const wait = answering ? checkingSince + CHECKING_SHOWN_MS - Date.now() : 0;

  if (shown?.phase !== "checking" && view.phase === "checking") checkingSince = Date.now();

  if (wait <= 0) {
    updatesStore.setState({ view, problem: null });

    return;
  }

  updatesStore.setState({ problem: null });
  held = setTimeout(() => {
    held = null;

    // Only over the checking row it waited behind: a reset or a newer view wins.
    if (updatesStore.getState().view === shown) updatesStore.setState({ view });
  }, wait);
};

const applySnapshot = (result: Result<AppUpdateView>, expected: number) => {
  if (revision !== expected) return;

  if (result.ok) {
    revision += 1;
    show(result.value);
  } else updatesStore.setState({ problem: result.error.message });
};

export const connectUpdates = (api: PolarisApi) => {
  if (!resolveClientCapabilities(api.capabilities).updates) return () => {};

  const expected = revision;

  const stop = api.onAppEvent((event) => {
    if (event.kind === "updates") {
      revision += 1;
      show(event.updates);
    }
  });

  void api.request("updates.get", {}).then((result) => {
    applySnapshot(result, expected);
  });

  return stop;
};

export const checkForUpdates = async () => {
  const expected = revision;

  updatesStore.setState({ problem: null });
  const result = await polaris().request("updates.check", {});

  applySnapshot(result, expected);
};

/** One settings change at a time; its reply loses to any AppEvent that came first. */
const changeSetting = async (request: () => Promise<Result<AppUpdateView>>) => {
  if (updatesStore.getState().changing) return;
  const expected = revision;

  updatesStore.setState({ changing: true, problem: null });
  const result = await request();
  applySnapshot(result, expected);
  updatesStore.setState({ changing: false });
};

export const setAutomaticUpdates = (enabled: boolean) =>
  changeSetting(() => polaris().request("updates.setAutomatic", { enabled }));

/** Main persists the Channel and asks its feed at once. */
export const setUpdateChannel = (channel: AppUpdateChannel) =>
  changeSetting(() => polaris().request("updates.setChannel", { channel }));

export const restartToUpdate = async () => {
  const result = await polaris().request("updates.restart", {});

  if (!result.ok) updatesStore.setState({ problem: result.error.message });
};

export const showUpdateInFinder = async () => {
  const result = await polaris().request("updates.showInFinder", {});

  if (!result.ok) updatesStore.setState({ problem: result.error.message });
};

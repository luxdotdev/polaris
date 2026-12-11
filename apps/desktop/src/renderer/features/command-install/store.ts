import { createLatest } from "@polaris/view-state";
import { Option } from "effect";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { CommandInstallView, CommandLocation } from "../../../shared/commandInstall.ts";
import type { Result } from "../../../shared/api.ts";
import { polaris } from "../bridge.ts";

export interface CommandInstallState {
  readonly view: CommandInstallView | null;
  readonly problem: string | null;
  readonly busy: boolean;
}

export const commandInstallStore = createStore<CommandInstallState>(() => ({
  view: null,
  problem: null,
  busy: false,
}));

/** Every answer carries the whole view: only the newest request's lands (01-5). */
const latest = createLatest<"command">();

/** A refresh asked for while a change runs; it runs once the change answers. */
let refreshAfterChange = false;

export const useCommandInstall = () => useStore(commandInstallStore);

const receive = (result: Result<CommandInstallView>) => {
  if (result.ok) commandInstallStore.setState({ view: result.value, problem: null });
  else commandInstallStore.setState({ problem: result.error.message });
};

const ask = async (task: () => Promise<Result<CommandInstallView>>, failure: string) => {
  try {
    const answer = await latest.run("command", task);

    if (Option.isSome(answer)) receive(answer.value);
  } catch {
    commandInstallStore.setState({ problem: failure });
  }
};

export const refreshCommandInstall = async () => {
  if (commandInstallStore.getState().busy) {
    refreshAfterChange = true;

    return;
  }

  await ask(
    () => polaris().request("commandInstall.get", {}),
    "Couldn't read the command installation"
  );
};

/** Retry after a failed read: back to Reading until the answer lands. */
export const retryCommandInstall = () => {
  commandInstallStore.setState({ problem: null });

  return refreshCommandInstall();
};

export const changeCommandInstall = async (
  action: "install" | "uninstall",
  location: CommandLocation
) => {
  if (commandInstallStore.getState().busy) return;
  commandInstallStore.setState({ busy: true, problem: null });

  try {
    await ask(
      () => polaris().request("commandInstall.change", { action, location }),
      "Couldn't change the command installation"
    );
  } finally {
    commandInstallStore.setState({ busy: false });
  }

  if (!refreshAfterChange) return;
  refreshAfterChange = false;
  void refreshCommandInstall();
};

export const dismissCommandInstall = () =>
  ask(() => polaris().request("commandInstall.dismiss", {}), "Couldn't dismiss the command offer");

/** A test's teardown. */
export const resetCommandInstall = () => {
  latest.clear();
  refreshAfterChange = false;
  commandInstallStore.setState({ view: null, problem: null, busy: false });
};

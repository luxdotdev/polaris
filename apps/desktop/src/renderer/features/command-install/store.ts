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
  /** A failed install or dismiss from the setup row; the row shows only this one (01-5). */
  readonly offerProblem: string | null;
  readonly busy: boolean;
}

export const commandInstallStore = createStore<CommandInstallState>(() => ({
  view: null,
  problem: null,
  offerProblem: null,
  busy: false,
}));

/** Every answer carries the whole view: only the newest request's lands (01-5). */
const latest = createLatest<"command">();

/** A refresh asked for while a change runs; it runs once the change answers. */
let refreshAfterChange = false;

export const useCommandInstall = () => useStore(commandInstallStore);

/** Where a request came from: only the setup row's own failures show on it. */
export type CommandOrigin = "settings" | "setup";

const fail = (message: string, origin: CommandOrigin) =>
  commandInstallStore.setState((state) => ({
    problem: message,
    offerProblem: origin === "setup" ? message : state.offerProblem,
  }));

const receive = (result: Result<CommandInstallView>, origin: CommandOrigin) => {
  if (result.ok)
    commandInstallStore.setState({ view: result.value, problem: null, offerProblem: null });
  else fail(result.error.message, origin);
};

const ask = async (
  task: () => Promise<Result<CommandInstallView>>,
  failure: string,
  origin: CommandOrigin = "settings"
) => {
  try {
    const answer = await latest.run("command", task);

    if (Option.isSome(answer)) receive(answer.value, origin);
  } catch {
    fail(failure, origin);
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
  location: CommandLocation,
  origin: CommandOrigin = "settings"
) => {
  if (commandInstallStore.getState().busy) return;
  commandInstallStore.setState({ busy: true, problem: null, offerProblem: null });

  try {
    await ask(
      () => polaris().request("commandInstall.change", { action, location }),
      "Couldn't change the command installation",
      origin
    );
  } finally {
    commandInstallStore.setState({ busy: false });
  }

  if (!refreshAfterChange) return;
  refreshAfterChange = false;
  void refreshCommandInstall();
};

export const dismissCommandInstall = () =>
  ask(
    () => polaris().request("commandInstall.dismiss", {}),
    "Couldn't dismiss the command offer",
    "setup"
  );

/** A test's teardown. */
export const resetCommandInstall = () => {
  latest.clear();
  refreshAfterChange = false;
  commandInstallStore.setState({ view: null, problem: null, offerProblem: null, busy: false });
};

/** Each Commit box's run (04-8), by explorer key, outside the panel so it outlives a remount. */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { commitRunMachine, type RunEvent } from "../model/commitRun.ts";

const runs = createMachineStore(commitRunMachine);

export const sendRun = (key: string, event: RunEvent) => runs.send(key, event);

export const runOf = (key: string) => runs.get(key);

export const useCommitRun = (key: string) =>
  useSyncExternalStore(runs.subscribe, () => runs.get(key));

/** Tests only: forget every run. */
export const forgetCommitRuns = () => runs.clear();

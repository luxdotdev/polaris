/**
 * Accept runs, kept outside any component and keyed by what is accepted (Host, session, Turn
 * through), so the popover can close and reopen mid-run. Only `submitAccept` starts one.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { type AcceptPorts, runAccept } from "../model/flow.ts";
import { acceptRunMachine, type RunSnapshot, type Sent } from "../model/run.ts";

const runs = createMachineStore(acceptRunMachine);

let attempts = 0;

export const acceptKey = (hostKey: string, sessionId: string, throughTurnId: string) =>
  `${hostKey}/${sessionId}/${throughTurnId}`;

export const acceptRunOf = (key: string): RunSnapshot => runs.get(key);

export const subscribeAcceptRuns = runs.subscribe;

export const useAcceptRun = (key: string): RunSnapshot =>
  useSyncExternalStore(runs.subscribe, () => runs.get(key));

/**
 * Runs Accept for `key` unless it is running or done; a failed run resumes where it stopped.
 * False when the machine ignored the submit, so nothing was sent.
 */
export const submitAccept = async (key: string, sent: Sent, ports: AcceptPorts) => {
  const attempt = ++attempts;

  if (!runs.send(key, { type: "submit", attempt, sent })) return false;
  const { progress } = runs.get(key).context;

  const outcome = await runAccept(
    sent.request,
    ports,
    (step) => void runs.send(key, { type: "step", attempt, step }),
    progress
  );

  runs.send(key, { type: "finish", attempt, outcome });

  return true;
};

/** A test's teardown. */
export const clearAcceptRuns = () => runs.clear();

/**
 * What a Host lets this phone do. Daemons up to v0.15.0 fork (`session.fork`) and stop a Harness's
 * Subagent (`session.stop-subagent`) but refuse both from a Linked Device, so each needs its
 * `linked-devices.*` capability too (ENG-546, ENG-1427).
 */
import type { Capability } from "@polaris/protocol";

/** "here": from the phone; "desktop-only": the Host forks, but not for a Linked Device. */
export type ForkOffer = "here" | "desktop-only" | "none";

export const forkOffer = (capabilities: ReadonlyArray<Capability>): ForkOffer => {
  if (!capabilities.includes("session.fork")) return "none";

  return capabilities.includes("linked-devices.fork") ? "here" : "desktop-only";
};

/** Whether the Host takes this phone's Stop on a Harness's Subagent; its Harness has a say too. */
export const mayStopSubagents = (capabilities: ReadonlyArray<Capability>): boolean =>
  capabilities.includes("session.stop-subagent") &&
  capabilities.includes("linked-devices.stop-subagent");

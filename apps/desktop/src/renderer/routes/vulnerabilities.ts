/**
 * What the Vulnerabilities view opens on: a Workspace on a Host, and one record in it when the
 * link named one. A conversation row's "Open in Vulnerabilities" sets it with
 * `openVulnerabilities`; the view reads `useVulnerabilitiesIntent` and selects the record.
 */
import type { VulnerabilityId, WorkspaceId } from "@polaris/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { ShellActions } from "./navigation.ts";

export interface VulnerabilitiesIntent {
  readonly view: "vulnerabilities";
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  /** Null opens the Workspace's list. */
  readonly vulnerabilityId: VulnerabilityId | null;
}

export const vulnerabilitiesRoute = createStore<{ readonly intent: VulnerabilitiesIntent | null }>(
  () => ({ intent: null })
);

export const useVulnerabilitiesIntent = (): VulnerabilitiesIntent | null =>
  useStore(vulnerabilitiesRoute, (s) => s.intent);

/** Opens the Vulnerabilities view on `intent`; Settings, if open, closes. */
export const openVulnerabilities = (
  actions: Pick<ShellActions, "setMode">,
  intent: VulnerabilitiesIntent
) => {
  vulnerabilitiesRoute.setState({ intent });
  actions.setMode("vulnerabilities");
};

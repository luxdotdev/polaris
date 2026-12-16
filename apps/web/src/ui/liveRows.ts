/** Your hosts' rows from the renderer store: each Host's Connection State and what its feed holds. */
import { sessionNeedsYou } from "@polaris/protocol";
import type { HostView } from "../../../desktop/src/shared/api.ts";
import { activeSessions } from "../../../desktop/src/renderer/routes/topBar.ts";
import type { HostModel } from "../../../desktop/src/renderer/store/hostModel.ts";
import type { WebHostDescriptor } from "../bridge/credentials.ts";
import { type HostCounts, type HostRow, hostRowStatusOf } from "./hostRows.ts";

// The Desktop App's attention policy: an Interrupted Turn waits on Continue, a quiet Lead's question doesn't.
const countsOf = (model: HostModel | undefined): HostCounts | null => {
  if (model === undefined || !model.synchronized) return null;

  const needYou = activeSessions(model).filter(sessionNeedsYou).length;

  return { workspaces: model.workspaces.size, sessions: model.sessions.size, needYou };
};

/** The Account Server's listing, for a Host that hasn't answered this page yet. */
export interface DirectoryHints {
  readonly daemonVersion: string | null;
  readonly lastSeenAt: number | null;
}

export const hostRowsOf = (
  hosts: ReadonlyArray<HostView>,
  models: Readonly<Record<string, HostModel>>,
  hints: Readonly<Record<string, DirectoryHints>> = {}
): ReadonlyArray<HostRow> =>
  hosts.map((host) => ({
    key: host.key,
    label: host.label,
    colour: host.colour,
    status: hostRowStatusOf({
      state: host.status.state,
      failure: host.status.failure,
      latencyMs: host.status.latencyMs,
      lastSeenAt: host.status.lastSeenAt ?? hints[host.key]?.lastSeenAt ?? null,
      daemonVersion: host.status.host?.daemonVersion ?? hints[host.key]?.daemonVersion ?? null,
    }),
    counts: countsOf(models[host.key]),
  }));

export const directoryHintsOf = (
  descriptors: ReadonlyArray<WebHostDescriptor>
): Readonly<Record<string, DirectoryHints>> =>
  Object.fromEntries(
    descriptors.map((d) => [
      d.key,
      { daemonVersion: d.daemonVersion ?? null, lastSeenAt: d.lastSeenAt ?? null },
    ])
  );

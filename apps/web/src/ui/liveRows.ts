/** Your hosts' rows from the renderer store: each Host's Connection State and what its feed holds. */
import type { HostView } from "../../../desktop/src/shared/api.ts";
import type { HostModel } from "../../../desktop/src/renderer/store/hostModel.ts";
import { type HostCounts, type HostRow, hostRowStatusOf } from "./hostRows.ts";

const countsOf = (model: HostModel | undefined): HostCounts | null => {
  if (model === undefined || !model.synchronized) return null;

  let needYou = 0;

  for (const entry of model.sessions.values()) if (entry.pendingApprovals.length > 0) needYou += 1;

  return { workspaces: model.workspaces.size, sessions: model.sessions.size, needYou };
};

export const hostRowsOf = (
  hosts: ReadonlyArray<HostView>,
  models: Readonly<Record<string, HostModel>>
): ReadonlyArray<HostRow> =>
  hosts.map((host) => ({
    key: host.key,
    label: host.label,
    colour: host.colour,
    status: hostRowStatusOf({
      state: host.status.state,
      failure: host.status.failure,
      latencyMs: host.status.latencyMs,
      lastSeenAt: host.status.lastSeenAt,
      daemonVersion: host.status.host?.daemonVersion ?? null,
    }),
    counts: countsOf(models[host.key]),
  }));

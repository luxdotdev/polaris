/**
 * A Data Source's pending approval as Data's connection card shows it: the same card the
 * conversation shows, answered through RespondToApproval, so either place settles both.
 */
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import type { ApprovalRequest, DataSource, SessionId } from "@polaris/protocol";
import { useMemo } from "react";
import { useApp } from "../../../shell/hooks.ts";
import { useOnSharedHost } from "../../sharing/index.ts";
import { useDataSourcesView } from "../data/hooks.tsx";
import { DataSourceApprovalCard } from "./DataSourceApprovalCard.tsx";
import { sameTarget } from "./decide.ts";
import { useRevokeWins } from "./revokeWins.ts";
import { askedBy, type DataSourceTarget, dataSourceTarget } from "./model.ts";

export interface PendingDataApprovalEntry {
  readonly request: ApprovalRequest;
  readonly target: DataSourceTarget;
  readonly sessionId: SessionId;
  readonly sessionTitle: string;
}

/**
 * The oldest open approval for this Data Source's target across the Host's Agent Sessions,
 * matched by server, database and user as the Daemon keys it, so a rename keeps it (F12).
 */
export const usePendingDataApproval = (
  hostKey: string,
  source: DataSource
): PendingDataApprovalEntry | null => {
  const sessions = useApp((s) => s.hostModels[hostKey]?.sessions);

  return useMemo(() => {
    let oldest: PendingDataApprovalEntry | null = null;

    for (const { session, pendingApprovals } of sessions?.values() ?? []) {
      for (const request of pendingApprovals) {
        const target = dataSourceTarget(request);

        if (target === null || !sameTarget(target, source)) continue;

        if (oldest !== null && oldest.request.openedAt <= request.openedAt) continue;
        oldest = { request, target, sessionId: session.id, sessionTitle: session.title };
      }
    }

    return oldest;
  }, [sessions, source]);
};

/** The card, over the asking session's checkout's live Data Sources list (V-387). */
const PendingCard = ({
  hostKey,
  pending,
}: {
  readonly hostKey: string;
  readonly pending: PendingDataApprovalEntry;
}) => {
  const { request, target, sessionId, sessionTitle } = pending;
  const hostLabel = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.label ?? "this host");
  const { view } = useDataSourcesView({ hostKey, sessionId });
  const theirs = useOnSharedHost(hostKey);
  const revokeWins = useRevokeWins(hostKey);

  return (
    <DataSourceApprovalCard
      hostKey={hostKey}
      request={request}
      target={target}
      who={askedBy(sessionTitle)}
      hostLabel={hostLabel}
      theirs={theirs}
      sources={view}
      revokeWins={revokeWins}
    />
  );
};

/** For the connection card: the source's pending approval, or nothing. */
export const PendingDataApproval = ({
  hostKey,
  source,
}: {
  readonly hostKey: string;
  readonly source: DataSource;
}) => {
  const pending = usePendingDataApproval(hostKey, source);

  if (pending === null) return null;

  return (
    <PendingCard
      key={hostApprovalKey(hostKey, pending.request)}
      hostKey={hostKey}
      pending={pending}
    />
  );
};

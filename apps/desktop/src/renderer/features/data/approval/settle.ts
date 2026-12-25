/**
 * Once a target is approved here, other Agent Sessions already asking for it are answered too, once,
 * so none stays Needs You for what Data shows approved (F3). Mounted once, with the inbox.
 */
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import type { ApprovalRequest } from "@polaris/protocol";
import { useEffect } from "react";
import { useStore } from "zustand";
import { useApp } from "../../../shell/hooks.ts";
import type { HostModel } from "../../../store/hostModel.ts";
import { decide } from "../../needs-you/respond.ts";
import { forgetLeftAnswers } from "../write/answer.ts";
import { denyStore, forgetDeny } from "../write/deny.ts";
import {
  coveredPending,
  decisionStore,
  forgetAnswersExcept,
  notePending,
  type PendingOn,
  pruneGrants,
} from "./decide.ts";
import { approveDecision } from "./model.ts";
import { revokeWinsOn } from "./revokeWins.ts";

const pendingOn = (model: HostModel): ReadonlyArray<PendingOn> =>
  [...model.sessions.values()].flatMap(({ session, pendingApprovals }) =>
    pendingApprovals.map((request: ApprovalRequest) => ({ sessionId: session.id, request }))
  );

/**
 * One pass over what each Host has pending: grants follow it, covered requests are answered for
 * the user, and answers and Deny reasons, sent or not, of requests that left go. Runs on every change.
 */
export const settleCovered = (
  asking: ReadonlyMap<string, ReadonlyArray<PendingOn>>,
  revokeWins: (hostKey: string) => boolean
) => {
  const perHost = new Map<string, ReadonlySet<string>>();

  for (const [hostKey, on] of asking)
    perHost.set(hostKey, new Set(on.map(({ request }) => hostApprovalKey(hostKey, request))));

  notePending(perHost);
  pruneGrants(perHost);
  const grants = decisionStore.getState().grants;

  // One answer per request, shared with its card; one refused is left to the user, as is every
  // one on a Host where a revoke may lose: `decide` sends nothing there.
  for (const [hostKey, on] of asking) {
    const forUser = { revokeWins: revokeWins(hostKey) };

    for (const { sessionId, request } of coveredPending(hostKey, on, grants))
      void decide({ hostKey, sessionId, request }, approveDecision("target"), forUser);
  }

  const pending = new Set([...perHost.values()].flatMap((keys) => [...keys]));

  forgetAnswersExcept(pending);
  forgetLeftAnswers(pending);

  for (const key of Object.keys(denyStore.getState())) if (!pending.has(key)) forgetDeny(key);
};

export const useSettleCoveredApprovals = () => {
  const models = useApp((s) => s.hostModels);
  const hosts = useApp((s) => s.hosts);
  const shared = useApp((s) => s.sharedHosts);
  const grants = useStore(decisionStore, (s) => s.grants);

  useEffect(() => {
    const capable = new Set([...hosts, ...shared].flatMap((h) => (revokeWinsOn(h) ? [h.key] : [])));

    settleCovered(
      new Map(Object.entries(models).map(([hostKey, model]) => [hostKey, pendingOn(model)])),
      (hostKey) => capable.has(hostKey)
    );
  }, [models, hosts, shared, grants]);
};

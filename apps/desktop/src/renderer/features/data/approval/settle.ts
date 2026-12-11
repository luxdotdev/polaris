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
import {
  coveredPending,
  decisionStore,
  forgetAnswersExcept,
  type PendingOn,
  pruneGrants,
} from "./decide.ts";
import { approveDecision } from "./model.ts";

const pendingOn = (model: HostModel): ReadonlyArray<PendingOn> =>
  [...model.sessions.values()].flatMap(({ session, pendingApprovals }) =>
    pendingApprovals.map((request: ApprovalRequest) => ({ sessionId: session.id, request }))
  );

/**
 * One pass over what each Host has pending: grants follow it, covered requests are answered for
 * the user, and answers of requests that left go. The hook runs it on every change.
 */
export const settleCovered = (asking: ReadonlyMap<string, ReadonlyArray<PendingOn>>) => {
  const perHost = new Map<string, ReadonlySet<string>>();

  for (const [hostKey, on] of asking)
    perHost.set(hostKey, new Set(on.map(({ request }) => hostApprovalKey(hostKey, request))));

  pruneGrants(perHost);
  const grants = decisionStore.getState().grants;

  // One answer per request, shared with its card; one refused is left to the user.
  for (const [hostKey, on] of asking)
    for (const { sessionId, request } of coveredPending(hostKey, on, grants))
      void decide({ hostKey, sessionId, request }, approveDecision("target"), true);

  forgetAnswersExcept(new Set([...perHost.values()].flatMap((keys) => [...keys])));
};

export const useSettleCoveredApprovals = () => {
  const models = useApp((s) => s.hostModels);
  const grants = useStore(decisionStore, (s) => s.grants);

  useEffect(() => {
    settleCovered(
      new Map(Object.entries(models).map(([hostKey, model]) => [hostKey, pendingOn(model)]))
    );
  }, [models, grants]);
};

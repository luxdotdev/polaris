/**
 * The Data Source Approval card (DESIGN.md, Data; Paper "Let agents read analytics?"): the exact
 * target in a well, the scope, Deny and Approve, and the Host that remembers it. A Needs You.
 * Every view of one request shares its scope and its answer's machine (03-10), so all agree.
 */
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import type { ApprovalDecision, ApprovalRequest } from "@polaris/protocol";
import { useEffect } from "react";
import { useShownApproval } from "../../../shell/approvalInView.ts";
import { decide as send } from "../../needs-you/respond.ts";
import { ApprovalFrame, ApprovalNote, ApprovalScope, ApprovalWell } from "./ApprovalAnatomy.tsx";
import {
  type Answer,
  approvalCardInput,
  approvalCardViewOf,
  ApprovalCardView,
  useApprovalAnswer,
} from "./answer.ts";
import { setApprovalScope, startAnswer, useApprovalScope } from "./decide.ts";
import {
  approvalBody,
  approvalTitle,
  approveDecision,
  DATA_APPROVAL_FOOTNOTE,
  type DataSourceTarget,
  denyDecision,
  rememberedOn,
  SCOPES,
  scopeNote,
  targetRows,
} from "./model.ts";

export interface DataSourceApprovalCardProps {
  readonly hostKey: string;
  readonly request: ApprovalRequest;
  readonly target: DataSourceTarget;
  /** The asking Agent Session's title, "Backfill currency", in every view. */
  readonly who: string;
  readonly hostLabel: string;
  /** The target is approved already (another session's request, another device): it settles. */
  readonly alreadyApproved: boolean;
}

export const DataSourceApprovalCard = ({
  hostKey,
  request,
  target,
  who,
  hostLabel,
  alreadyApproved,
}: DataSourceApprovalCardProps) => {
  const key = hostApprovalKey(hostKey, request);
  const scope = useApprovalScope(key);
  const snapshot = useApprovalAnswer(key);
  const shownRef = useShownApproval(key);
  const view = approvalCardViewOf(approvalCardInput(snapshot, alreadyApproved));
  const open = snapshot.value === "open";

  const decide = (answer: Answer, decision: ApprovalDecision) => {
    if (startAnswer(key, answer, false))
      void send({ hostKey, sessionId: request.sessionId, request }, decision);
  };

  // Approved already, the request only holds the agent up: answering it lets it go on, once.
  useEffect(() => {
    if (alreadyApproved && open && startAnswer(key, "approved", true))
      void send({ hostKey, sessionId: request.sessionId, request }, approveDecision("target"));
  }, [alreadyApproved, open, hostKey, key, request]);

  const { settled, problem } = ApprovalCardView.$match(view, {
    Asking: ({ problem: p }) => ({ settled: null, problem: p }),
    Sending: ({ line }) => ({ settled: line, problem: null }),
    Settled: ({ line }) => ({ settled: line, problem: null }),
  });

  return (
    <ApprovalFrame
      shownRef={shownRef}
      testId="data-approval"
      title={approvalTitle(target)}
      body={approvalBody(who, target)}
      remembered={rememberedOn(hostLabel)}
      settled={settled}
      problem={problem}
      onDeny={() => decide("denied", denyDecision())}
      onApprove={() => decide("approved", approveDecision(scope))}
    >
      <ApprovalWell rows={targetRows(target)} testId="data-approval-target" />
      <ApprovalScope
        options={SCOPES.map(({ scope: s, label }) => ({
          scope: s,
          label,
          note: scopeNote(target, s),
        }))}
        value={scope}
        disabled={!ApprovalCardView.$is("Asking")(view)}
        onChange={(s) => setApprovalScope(key, s)}
      />
      <ApprovalNote>{DATA_APPROVAL_FOOTNOTE}</ApprovalNote>
    </ApprovalFrame>
  );
};

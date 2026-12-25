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
  approvalCardInput,
  approvalCardViewOf,
  ApprovalCardView,
  useApprovalAnswer,
} from "./answer.ts";
import type { SourcesView } from "../data/hooks.tsx";
import { allowOnce, approveLabel, setApprovalScope, useApprovalScope } from "./decide.ts";
import { useListedApproval } from "./listed.ts";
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
  TEAMMATE_REMEMBERED,
} from "./model.ts";

export interface DataSourceApprovalCardProps {
  readonly hostKey: string;
  readonly request: ApprovalRequest;
  readonly target: DataSourceTarget;
  /** The asking Agent Session's title, "Backfill currency", in every view. */
  readonly who: string;
  readonly hostLabel: string;
  /** The Host is shared with you: only its owner allows more than this request. */
  readonly theirs: boolean;
  /**
   * The checkout's Data Sources: an approval it shows arriving for the target (another device,
   * Data) settles the request; one it held before the request, or kept through a failure, can't.
   */
  readonly sources: SourcesView;
  /** The Host lets a revoke beat an answer sent for the user; without it the card always asks. */
  readonly revokeWins: boolean;
}

export const DataSourceApprovalCard = ({
  hostKey,
  request,
  target,
  who,
  hostLabel,
  theirs,
  sources,
  revokeWins,
}: DataSourceApprovalCardProps) => {
  const key = hostApprovalKey(hostKey, request);
  const scope = useApprovalScope(key);
  const snapshot = useApprovalAnswer(key);
  const shownRef = useShownApproval(key);
  const listed = useListedApproval(sources, target, request.afterSequence, revokeWins);
  const { forUser } = listed;
  const view = approvalCardViewOf(approvalCardInput(snapshot, listed));
  const open = snapshot.value === "open";

  // `send` starts the request's one answer, or sends nothing while one is in flight or taken.
  const decide = (decision: ApprovalDecision) =>
    void send({ hostKey, sessionId: request.sessionId, request }, decision);

  // Approved already, the request only holds the agent up: answering it lets it go on, once.
  useEffect(() => {
    if (forUser && open)
      void send({ hostKey, sessionId: request.sessionId, request }, approveDecision("target"), {
        revokeWins,
      });
  }, [forUser, open, hostKey, request, revokeWins]);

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
      remembered={theirs ? TEAMMATE_REMEMBERED : rememberedOn(hostLabel)}
      settled={settled}
      problem={problem}
      onDeny={() => decide(denyDecision())}
      onApprove={() => decide(theirs ? allowOnce(request) : approveDecision(scope))}
      {...(theirs ? { approveLabel: approveLabel(request) } : {})}
    >
      <ApprovalWell rows={targetRows(target)} testId="data-approval-target" />
      {theirs ? null : (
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
      )}
      <ApprovalNote underWell={theirs}>{DATA_APPROVAL_FOOTNOTE}</ApprovalNote>
    </ApprovalFrame>
  );
};

/**
 * The Origin Approval card (DESIGN.md, Requests → States; Paper Q3): Data's approval anatomy for an
 * agent's Send to a Remote Origin. The conversation and Requests show the same card; answering in
 * either goes through RespondToApproval and settles both.
 */
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import {
  type ApprovalDecision,
  type ApprovalRequest,
  neededScope,
  type OriginApproval,
} from "@polaris/protocol";
import { useShownApproval } from "../../../shell/approvalInView.ts";
import { decide as send } from "../../needs-you/respond.ts";
import {
  ApprovalFrame,
  ApprovalNote,
  ApprovalScope,
  ApprovalWell,
} from "../../data/approval/ApprovalAnatomy.tsx";
import {
  allowOnce,
  approveLabel,
  setOriginApprovalScope,
  useDecidedHere,
  useOriginApprovalScope,
} from "../../data/approval/decide.ts";
import { denyDecision, rememberedOn, TEAMMATE_REMEMBERED } from "../../data/approval/model.ts";
import {
  approveOrigin,
  byLine,
  ORIGIN_SETTLED,
  originBody,
  originNote,
  originRows,
  originScopes,
  originTitle,
} from "./model.ts";

export interface OriginApprovalCardProps {
  readonly hostKey: string;
  readonly request: ApprovalRequest;
  readonly target: OriginApproval;
  /** The asking Agent Session's title, in every view. */
  readonly who: string;
  /** The asking Turn's number, when the view knows it. */
  readonly turn: number | null;
  readonly hostLabel: string;
  /** The Host is shared with you: only its owner allows more than this request. */
  readonly theirs: boolean;
}

export const OriginApprovalCard = ({
  hostKey,
  request,
  target,
  who,
  turn,
  hostLabel,
  theirs,
}: OriginApprovalCardProps) => {
  const key = hostApprovalKey(hostKey, request);
  const scope = useOriginApprovalScope(key, neededScope(target));
  const decided = useDecidedHere(key);
  const shownRef = useShownApproval(key);

  const decide = (decision: ApprovalDecision) =>
    void send({ hostKey, sessionId: request.sessionId, request }, decision);

  return (
    <ApprovalFrame
      shownRef={shownRef}
      testId="origin-approval"
      title={originTitle(target)}
      body={originBody(who, target)}
      remembered={theirs ? TEAMMATE_REMEMBERED : rememberedOn(hostLabel)}
      settled={decided === null ? null : ORIGIN_SETTLED[decided]}
      onDeny={() => decide(denyDecision())}
      onApprove={() => decide(theirs ? allowOnce(request) : approveOrigin(scope))}
      {...(theirs ? { approveLabel: approveLabel(request) } : {})}
    >
      <ApprovalWell rows={originRows(target, byLine(who, turn))} testId="origin-approval-target" />
      {theirs ? null : (
        <ApprovalScope
          options={originScopes(target)}
          value={scope}
          disabled={decided !== null}
          onChange={(s) => setOriginApprovalScope(key, s)}
        />
      )}
      <ApprovalNote underWell={theirs}>{originNote(target, theirs)}</ApprovalNote>
    </ApprovalFrame>
  );
};

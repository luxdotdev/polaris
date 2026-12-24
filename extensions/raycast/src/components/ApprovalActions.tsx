/** The answers an approval takes from here, for what of it is on screen. */
import { Action, Icon, type Keyboard } from "@raycast/api";
import type { ReactElement } from "react";
import { type ApprovalRequest, approveLabel } from "@polaris/sdk";
import { type ApprovalAnswer, approvalAnswers } from "../lib/approvals.ts";
import type { SessionRow } from "../lib/rows.ts";
import { usePolaris } from "../polaris.tsx";
import { AnswerForm } from "./AnswerForm.tsx";
import { attempt } from "./toast.ts";

const ANSWER: Keyboard.Shortcut = { modifiers: ["cmd", "shift"], key: "a" };

export const ApprovalActions = (props: {
  readonly row: SessionRow;
  readonly approval: ApprovalRequest;
  /** Shows the request, where its row doesn't already. */
  readonly details?: { readonly showing: boolean; readonly toggle: () => void };
  /** Offers "Always Approve" too, where the Daemon takes one from an Extension. */
  readonly always?: boolean;
}) => {
  const { client } = usePolaris();
  const { row, approval, details, always = false } = props;
  const { hostId, hostName, entry } = row;

  const allow = (remember: boolean) =>
    void attempt({ progress: "Approving…", done: "Approved", action: "approve", hostName }, () =>
      client.respondToApproval(hostId, entry.session.id, approval, { kind: "allow", remember })
    );

  const deny = () =>
    void attempt({ progress: "Denying…", done: "Denied", action: "deny", hostName }, () =>
      client.respondToApproval(hostId, entry.session.id, approval, { kind: "deny" })
    );

  const actions: Record<ApprovalAnswer, () => ReactElement | null> = {
    answer: () => (
      <Action.Push
        key="answer"
        title="Answer"
        icon={Icon.Message}
        shortcut={ANSWER}
        target={<AnswerForm row={row} question={approval} />}
      />
    ),
    show: () => (
      <Action
        key="show"
        title="Show Request"
        icon={Icon.Eye}
        shortcut={ANSWER}
        onAction={() => details?.toggle()}
      />
    ),
    approve: () => (
      <Action
        key="approve"
        title={approveLabel(approval)}
        icon={Icon.Check}
        shortcut={ANSWER}
        onAction={() => allow(false)}
      />
    ),
    deny: () => (
      <Action
        key="deny"
        title="Deny"
        icon={Icon.XMarkCircle}
        shortcut={{ modifiers: ["cmd", "shift"], key: "d" }}
        onAction={deny}
      />
    ),
    always: () =>
      always ? (
        <Action
          key="always"
          title="Always Approve"
          icon={Icon.CheckCircle}
          shortcut={{ modifiers: ["cmd", "shift", "opt"], key: "a" }}
          onAction={() => allow(true)}
        />
      ) : null,
  };

  return (
    <>{approvalAnswers(approval, details?.showing ?? true).map((answer) => actions[answer]())}</>
  );
};

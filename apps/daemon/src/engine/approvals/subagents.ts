import { ApprovalRequest, type Actor, type AgentSession } from "@polaris/protocol";
import { Predicate } from "effect";

/** Display attribution comes from the Daemon's spawn link, not the Harness request. */
export const attributeApproval = (session: AgentSession, request: ApprovalRequest) => {
  const { subagent: claimed, ...fields } = request;
  const child = session.subagent;

  if (child !== undefined)
    return ApprovalRequest.make({
      ...fields,
      subagent: { sessionId: session.id, name: child.name },
    });

  return claimed === undefined ? request : ApprovalRequest.make(fields);
};

/** A Grant (even one that otherwise approves) never answers a Polaris Subagent's request. */
export const subagentDecisionRefusal = (
  session: AgentSession | undefined,
  actor: Actor,
  fromAgent: boolean
) =>
  session?.subagent !== undefined &&
  (fromAgent ||
    (!Predicate.isTagged(actor, "Client") && !Predicate.isTagged(actor, "LinkedDevice")))
    ? "Only the user can answer a Polaris Subagent's approval."
    : null;

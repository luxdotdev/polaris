/** Which answers an Extension may give an approval (packages/protocol/computer-use.md). */
import {
  Actor,
  allowOnce,
  type AlwaysFacts,
  ApprovalDecision,
  type ApprovalRequest,
  Command,
  PairingId,
  plainAlwaysAllowed,
  RequestId,
  type SessionId,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";

/** How to answer an approval. */
export type ApprovalResponse =
  | { readonly kind: "allow"; readonly remember?: boolean }
  | { readonly kind: "deny"; readonly reason?: string }
  | { readonly kind: "answer"; readonly text: string };

/** An approval from a feed, or only its id. */
export type ApprovalRef = string | Pick<ApprovalRequest, "id" | "origin">;

const EXTENSION = Actor.cases.Extension.make({ pairingId: PairingId.make("sdk"), name: "sdk" });

/**
 * Whether an Extension may answer with `{ kind: "allow", remember: true }`. Never for a question,
 * a secret, computer use or a Grant (the user's alone), nor for what is allowed once or by its
 * own card's scope: a Data Source, a Data write, an origin or an inspector attach.
 */
export const alwaysAllowable = (request: AlwaysFacts): boolean =>
  request.kind !== "grant" && plainAlwaysAllowed(request, EXTENSION);

const allow = (approval: ApprovalRef, remember: boolean): ApprovalDecision =>
  remember || Predicate.isString(approval)
    ? ApprovalDecision.cases.Allow.make({ remember })
    : allowOnce(approval);

/** The answer to `approval`; allowed once, it names what the request asks when given the request. */
export const approvalCommand = (
  sessionId: SessionId,
  approval: ApprovalRef,
  response: ApprovalResponse
): Command =>
  Command.cases.RespondToApproval.make({
    sessionId,
    requestId: RequestId.make(Predicate.isString(approval) ? approval : approval.id),
    decision: Match.value(response).pipe(
      Match.discriminatorsExhaustive("kind")({
        allow: ({ remember }) => allow(approval, remember ?? false),
        deny: ({ reason }) => ApprovalDecision.cases.Deny.make({ reason: reason ?? null }),
        answer: ({ text }) => ApprovalDecision.cases.Answer.make({ text }),
      })
    ),
  });

/** Which answers an Extension may give an approval (packages/protocol/computer-use.md). */
import {
  Actor,
  allowOnce,
  type AlwaysFacts,
  ApprovalDecision,
  type ApprovalRequest,
  askedText,
  Command,
  hiddenNote,
  PairingId,
  plainAlwaysAllowed,
  RequestId,
  type SessionId,
} from "@polaris/protocol";
import { hasUnseen, showsRequest, statesRequest } from "@polaris/protocol/relay";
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

/** What to show of an approval, and whether what it shows is enough to approve it. */
export interface ApprovalDisplay {
  /** What it asks to run or change: a command's exact text, else its detail, else its title. */
  readonly text: string;
  /** Its title, where that says more than `text`; for a command, the agent's own words. */
  readonly title: string | null;
  /** Why it can't be approved from `text` and `title`; null when it can. */
  readonly note: string | null;
}

const noteOf = (request: ApprovalRequest, shown: string): string | null => {
  const hidden = hiddenNote(request);

  if (hidden !== null) return hidden;

  if (!statesRequest(request)) return "Some of this request isn't shown.";

  if (hasUnseen(`${request.title}${shown}`.replaceAll("\n", "")))
    return "This request holds characters you can't see.";

  return showsRequest(shown, request) ? null : "This request is too long to approve here.";
};

/**
 * What an Extension shows before it offers Approve, by the rules Polaris's own notifications
 * follow (V-564). Offer it only while `note` is null and `text` and `title` are wholly on screen;
 * else show `note` and send the user to Polaris. Deny is always safe to offer.
 */
export const approvalDisplay = (request: ApprovalRequest): ApprovalDisplay => {
  const text = askedText(request);
  const title = request.title === text ? null : request.title;
  const exact = request.kind === "command" && request.commandText !== undefined;

  return {
    text,
    title,
    note: noteOf(request, exact || title === null ? text : `${title}\n${text}`),
  };
};

/**
 * Answering from the inbox, hover cards and notifications: RespondToApproval, Continue, Retry
 * and Take back, dispatched like the conversation does, with the refusal shown as a toast.
 */
import { hostApprovalKey } from "../../../shared/approvalKey.ts";
import {
  type ApprovalDecision,
  type ApprovalRequest,
  hiddenNote,
  type RequestId,
  type SessionId,
} from "@polaris/protocol";
import { PixelHandIcon, showToast } from "@polaris/ui";
import { Predicate } from "effect";
import { createElement } from "react";
import { Commands, Decisions } from "../../commands.ts";
import { allowFor, forgetDecision, noteDecision, noteGrant } from "../data/approval/decide.ts";
import { askDenyReason } from "../data/write/deny.ts";
import { type DataWrite, writeName } from "../data/write/model.ts";
import { isApprovalOnScreen, revealApproval } from "../../shell/approvalInView.ts";
import { dispatch, send, showFailure, showRefusal } from "../session/dispatch.ts";
import { markAnswered } from "./answered.ts";

export interface RespondInput {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly requestId: string;
  readonly decision: ApprovalDecision;
}

export const respond = async ({ hostKey, sessionId, requestId, decision }: RespondInput) => {
  markAnswered(hostApprovalKey(hostKey, { sessionId, id: requestId }));

  return send(
    hostKey,
    Commands.RespondToApproval({
      sessionId,
      // SAFETY: request ids come from the Daemon's ApprovalRequested events.
      requestId: requestId as RequestId,
      decision,
    }),
    "Couldn't answer"
  );
};

/** An approval as the inbox, hover cards and notifications hold it. */
export interface ApprovalTarget {
  readonly hostKey: string;
  /** The session it shows in, which may be a Polaris Subagent's parent; never where it's answered. */
  readonly sessionId: SessionId;
  readonly request: ApprovalRequest;
}

const ANSWER_FAILED = "Couldn't answer";

/**
 * Whether the Host recorded the answer. An ack that recorded nothing (the request was resolved
 * already, its reply lost) is not taken: no grant follows it (V-391).
 */
const reachesHost = async (
  hostKey: string,
  request: ApprovalRequest,
  decision: ApprovalDecision
) => {
  markAnswered(hostApprovalKey(hostKey, request));

  try {
    const sent = await dispatch(
      hostKey,
      Commands.RespondToApproval({ sessionId: request.sessionId, requestId: request.id, decision })
    );

    if (!sent.ok) showRefusal(ANSWER_FAILED, sent.error, hostKey);
    else if (sent.sequence === null)
      showFailure(ANSWER_FAILED, "This request was already answered.");

    return sent.ok && sent.sequence !== null;
  } catch {
    return false;
  }
};

/** An answer sent for the user lets this request go on and never leaves a rule on the Host. */
const forOnce = (decision: ApprovalDecision): ApprovalDecision =>
  Predicate.isTagged(decision, "Allow") ? Decisions.Allow({ remember: false }) : decision;

const unseenWrite = (key: string, request: ApprovalRequest, decision: ApprovalDecision) =>
  request.dataWrite !== undefined &&
  Predicate.isTagged(decision, "Allow") &&
  !isApprovalOnScreen(key);

/** What an answer sent for the user rests on: whether a revoke beats it on this Host now. */
export interface ForUser {
  readonly revokeWins: boolean;
}

/**
 * Answers `request` on its own session (a Polaris Subagent's, when its parent shows it),
 * recording a Data Source Approval's decision for every view of it. Sends nothing, and is false,
 * while that request's answer is in flight or taken, or for a write's Allow while its card isn't
 * seen. `forUser` marks an answer sent for the user, once, and only where a revoke wins (V-394).
 */
export const decide = async (
  { hostKey, request }: ApprovalTarget,
  asked: ApprovalDecision,
  forUser: ForUser | null = null
) => {
  if (forUser?.revokeWins === false) return false;
  const auto = forUser !== null;
  const key = hostApprovalKey(hostKey, request);
  const decision = auto ? forOnce(asked) : asked;

  // A write runs only while its card is seen, from any path (V-392); else the card shows.
  if (unseenWrite(key, request, decision)) {
    revealApproval(key);

    return false;
  }

  if (!noteDecision(key, request, decision, auto)) return false;

  const sent = await reachesHost(hostKey, request, decision);

  if (sent) noteGrant(hostKey, request, decision);
  else forgetDecision(key);

  return sent;
};

/** Approve found no card to show and nowhere to open it, so it says where to go. */
const toastNotShown = (title: string, message: string) =>
  showToast({
    source: "starlight",
    icon: createElement(PixelHandIcon, { size: 16 }),
    title,
    message,
  });

const writeNotShown = (write: DataWrite) =>
  toastNotShown(
    `Review the ${writeName(write)} in its session`,
    "A write runs only while its SQL and Run row are on screen."
  );

/**
 * Approves from outside the request's card, so a Data Source or an origin is allowed once, whatever
 * `remember` says (V-382). A write runs only while its card's SQL, dry run and Run row are seen (the window shown and focused, the
 * card in view and uncovered), and so does a request with a hidden part (V-547); else `open` and
 * the card show, or, with neither, a toast says so.
 */
export const approve = async (target: ApprovalTarget, remember = false, open?: () => void) => {
  const write = target.request.dataWrite;
  const key = hostApprovalKey(target.hostKey, target.request);

  const hidden = hiddenNote(target.request);

  if ((write !== undefined || hidden !== null) && !isApprovalOnScreen(key)) {
    open?.();

    if (!revealApproval(key) && open === undefined) {
      if (write !== undefined) writeNotShown(write);
      else toastNotShown("Review the request in its session", hidden ?? "");
    }

    return false;
  }

  return decide(target, allowFor(target.request, remember));
};

/**
 * A write is never denied blind: `open` shows its session, where the card's reason field opens,
 * as the agent needs the why.
 */
export const deny = async (target: ApprovalTarget, open?: () => void) => {
  if (target.request.dataWrite === undefined)
    return decide(target, Decisions.Deny({ reason: null }));
  open?.();
  askDenyReason(hostApprovalKey(target.hostKey, target.request));

  return false;
};

export const answer = (input: Omit<RespondInput, "decision">, text: string) =>
  respond({ ...input, decision: Decisions.Answer({ text }) });

/** An Interrupted Turn after a restart: pick it up where it stopped. */
export const continueTurn = (hostKey: string, sessionId: SessionId) =>
  send(hostKey, Commands.Continue({ sessionId }), "Couldn't continue");

/** A Failed Turn: send its prompt again as a new Turn. */
export const retryTurn = (hostKey: string, sessionId: SessionId) =>
  send(hostKey, Commands.Retry({ sessionId }), "Couldn't retry");

/** In Terminal: hand the session back to Polaris. */
export const takeBack = (hostKey: string, sessionId: SessionId) =>
  send(hostKey, Commands.ReturnFromTerminal({ sessionId }), "Couldn't take it back");

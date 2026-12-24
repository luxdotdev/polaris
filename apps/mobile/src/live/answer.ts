/**
 * Answers from the Live Activity's takeover. Its LiveActivityIntent runs in the app and hands
 * `{hostId, sessionId, requestId, line, decision}` to JS, which sends it as a notification's
 * answer once that Host's own feed confirms the request: any linked Host can seal a slice.
 */
import { type ApprovalRequest, RequestId, SessionId } from "@polaris/protocol";
import { showsLiveRequest } from "@polaris/protocol/relay";
import { Option, Result, Schema } from "effect";
import type { HostFeedState } from "../home/feed/fold.ts";
import { decisionOf } from "../home/model/respond.ts";
import { approvalAnswer, type Answer, confirmRequest } from "../push/answer.ts";

export const LiveAnswer = Schema.Struct({
  hostId: Schema.String,
  sessionId: SessionId,
  requestId: RequestId,
  /** The request's line as the takeover showed it, whole: a cut line is answered in the app. */
  line: Schema.String,
  decision: Schema.Literals(["approve", "always", "deny"]),
});

export type LiveAnswer = typeof LiveAnswer.Type;

/** What `takeAnswers` hands over; None for anything the intent didn't send. */
export const decodeLiveAnswer = Schema.decodeUnknownOption(LiveAnswer);

/**
 * The request the answer names, when `feed`, from the Host it names, has it open in that session
 * with the line the user saw; else null. A slice from another Host can't steer an answer to this one.
 */
export const confirmedBy = (feed: HostFeedState, answer: LiveAnswer): ApprovalRequest | null => {
  // The parent's feed entry can hold the child's request. Match the owner, not the entry's id.
  for (const { pendingApprovals } of feed.sessions.values()) {
    const request = pendingApprovals.find(
      (pending) => pending.sessionId === answer.sessionId && pending.id === answer.requestId
    );

    if (request === undefined) continue;

    // Exact: a prefix match would let a forged "…" stand for any request.
    return Option.getOrNull(
      Result.getSuccess(
        confirmRequest(
          request,
          answer.decision,
          (r) => showsLiveRequest(answer.line, r),
          // Choices and an attach’s process are reviewed in the app.
          (r) => r.kind === "question" || r.profileAttach !== undefined
        )
      )
    );
  }

  return null;
};

/** The answer to `request`, as `confirmedBy` found it on the Host: Approve names what it asks. */
export const liveAnswerOf = (
  { hostId, sessionId, requestId, decision }: LiveAnswer,
  request: Pick<ApprovalRequest, "origin">
): Answer => approvalAnswer(hostId, sessionId, requestId, decisionOf(request, { kind: decision }));

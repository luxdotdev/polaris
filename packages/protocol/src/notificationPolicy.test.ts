import { expect, test } from "bun:test";
import { Struct } from "effect";
import { ApprovalRequest } from "./domain.ts";
import { RequestId, SessionId, TurnId } from "./ids.ts";
import { attentionRequests, sessionNeedsYou } from "./notificationPolicy.ts";

const question = new ApprovalRequest({
  id: RequestId.make("q"),
  sessionId: SessionId.make("lead"),
  turnId: TurnId.make("t"),
  kind: "question",
  title: "Which bucket?",
  detail: null,
  options: [],
  openedAt: "2026-01-01T00:00:00.000Z",
});

test.each([
  ["a quiet Lead's question is its Navigator's", question, true, false],
  [
    "one handed to the user is theirs",
    new ApprovalRequest(Struct.assign(question, { forUser: true as const })),
    true,
    true,
  ],
  ["a Lead with no Navigator asks the user", question, false, true],
] as const)("%s", (_, request, quietLead, shown) => {
  const entry = {
    session: { state: "needs-you" as const },
    pendingApprovals: [request],
    quietLead,
  };

  expect(attentionRequests(entry)).toEqual(shown ? [request] : []);
  expect(sessionNeedsYou(entry)).toBe(shown);
});

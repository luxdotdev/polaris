import { inspecting, type SessionId } from "@polaris/protocol";
import type { ConstellationRecord } from "../store/constellation.ts";
import { activeAttempt } from "./projections.ts";

/** The Lead's next step when nothing waits on it. */
export const IDLE_NEXT = "Dispatch ready tasks or update the graph.";

/** A worker's next step, by its own Attempt's state; it never dispatches or reviews (ENG-1234). */
const workerNext = (state: string) => {
  if (state === "review")
    return "Your Claim is in review. Wait for the Lead; claim again only if your branch head changes.";

  if (state === "blocked")
    return "You are blocked. End this Turn; acceptance or a Lead message resumes you.";

  return "Continue your Task; claim when your branch holds the work.";
};

/** What the reader does next: its own Attempt's step, or the Lead's. */
export const nextAction = (record: ConstellationRecord, reader?: SessionId, leaderless = false) => {
  const own =
    reader === undefined || reader === record.graph.leadSessionId
      ? undefined
      : record.graph.attempts.findLast((a) => a.sessionId === reader && activeAttempt(a));

  if (own !== undefined) return workerNext(own.state);

  if (leaderless) return `Unarchive the Lead's session, ${record.graph.leadSessionId}.`;

  if (record.graph.attempts.some((a) => a.state === "review" && !inspecting(a)))
    return "Review the pending claims.";

  if (record.graph.openQuestions.length > 0) return "Answer the open questions.";

  return IDLE_NEXT;
};

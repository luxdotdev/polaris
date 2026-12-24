import { type AgentSession, SessionSummary } from "@polaris/protocol";

/** `summary` with its session swapped by a compat rewrite; every other field, Unseen too, kept. */
export const withSession = (summary: SessionSummary, session: AgentSession): SessionSummary => {
  const fields = {
    session,
    pendingApprovals: summary.pendingApprovals,
    lastTurnPreview: summary.lastTurnPreview,
    subagents: summary.subagents,
    ...(summary.latestTurnId === undefined ? undefined : { latestTurnId: summary.latestTurnId }),
  };

  if (summary.unseenSince === undefined) return new SessionSummary(fields);

  return new SessionSummary({ ...fields, unseenSince: summary.unseenSince });
};

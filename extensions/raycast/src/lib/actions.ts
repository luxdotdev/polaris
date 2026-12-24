import type { PolarisClient, SessionEntry } from "@polaris/sdk";
import type { SessionRow } from "./rows.ts";

/** Whether the session can take SendTurn (the SDK does not queue or steer it). */
export const canSendTurn = ({ session, pendingApprovals }: SessionEntry): boolean => {
  if (session.worktreeSetup?.status === "running" || pendingApprovals.length > 0) return false;

  return (
    session.state === "idle" ||
    session.state === "dormant" ||
    session.state === "failed" ||
    session.state === "limited" ||
    session.state === "needs-you"
  );
};

/** Stops the Turn the row shows; the Host refuses if another one has started since. */
export const interruptTurn = (
  client: Pick<PolarisClient, "interrupt">,
  { hostId, entry }: Pick<SessionRow, "hostId" | "entry">
): Promise<void> =>
  client.interrupt(
    hostId,
    entry.session.id,
    entry.latestTurnId === undefined ? {} : { turnId: entry.latestTurnId }
  );

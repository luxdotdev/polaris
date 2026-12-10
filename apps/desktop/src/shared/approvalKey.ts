interface ApprovalIdentity {
  readonly sessionId: string;
  readonly id: string;
}

/** The owner, not the Agent Session displaying the request. */
export const approvalKey = ({ sessionId, id }: ApprovalIdentity) => JSON.stringify([sessionId, id]);

/** Identity in stores and views spanning more than one Host. */
export const hostApprovalKey = (hostKey: string, { sessionId, id }: ApprovalIdentity) =>
  JSON.stringify([hostKey, sessionId, id]);

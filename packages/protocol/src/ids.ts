import { Schema } from "effect";

export const Timestamp = Schema.String; // ISO-8601, UTC

export type Timestamp = typeof Timestamp.Type;

export const HostId = Schema.String.pipe(Schema.brand("HostId"));

export type HostId = typeof HostId.Type;

export const WorkspaceId = Schema.String.pipe(Schema.brand("WorkspaceId"));

export type WorkspaceId = typeof WorkspaceId.Type;

export const SessionId = Schema.String.pipe(Schema.brand("SessionId"));

export type SessionId = typeof SessionId.Type;

export const TurnId = Schema.String.pipe(Schema.brand("TurnId"));

export type TurnId = typeof TurnId.Type;

export const WorktreeId = Schema.String.pipe(Schema.brand("WorktreeId"));

export type WorktreeId = typeof WorktreeId.Type;

/** A Subagent, as its driver names it (Claude's Task tool use id, Codex's agent thread id). */
export const SubagentId = Schema.String.pipe(Schema.brand("SubagentId"));

export type SubagentId = typeof SubagentId.Type;

/** An approval or question a Harness is blocked on. */
export const RequestId = Schema.String.pipe(Schema.brand("RequestId"));

export type RequestId = typeof RequestId.Type;

/** Chosen by the Client; the Daemon stores a receipt so a retried command is applied once. */
export const CommandId = Schema.String.pipe(Schema.brand("CommandId"));

export type CommandId = typeof CommandId.Type;

export const AttachmentId = Schema.String.pipe(Schema.brand("AttachmentId"));

export type AttachmentId = typeof AttachmentId.Type;

export const TerminalId = Schema.String.pipe(Schema.brand("TerminalId"));

export type TerminalId = typeof TerminalId.Type;

/** Id of a binary side-chunk stream travelling beside the JSON frames. */
export const BlobId = Schema.String.pipe(Schema.brand("BlobId"));

export type BlobId = typeof BlobId.Type;

/** Global, gapless event sequence on one Host. */
export const Sequence = Schema.Int.pipe(Schema.brand("Sequence"));

export type Sequence = typeof Sequence.Type;

/** A Review Checkout, chosen by the Client that opens it. */
export const ReviewCheckoutId = Schema.String.pipe(Schema.brand("ReviewCheckoutId"));

export type ReviewCheckoutId = typeof ReviewCheckoutId.Type;

export const RiskSummaryId = Schema.String.pipe(Schema.brand("RiskSummaryId"));

export type RiskSummaryId = typeof RiskSummaryId.Type;

/** A Risk Finding within its Risk Summary; `RiskFinding.identity` is what survives commits. */
export const RiskFindingId = Schema.String.pipe(Schema.brand("RiskFindingId"));

export type RiskFindingId = typeof RiskFindingId.Type;

/** Chosen by the Client that records the Verdict. */
export const VerdictId = Schema.String.pipe(Schema.brand("VerdictId"));

export type VerdictId = typeof VerdictId.Type;

/** A Pairing: an Extension's link to one Host (CONTEXT.md: Pairing). */
export const PairingId = Schema.String.pipe(Schema.brand("PairingId"));

export type PairingId = typeof PairingId.Type;

/** A Linked Device on this Host (CONTEXT.md: Linked Device). */
export const LinkedDeviceId = Schema.String.pipe(Schema.brand("LinkedDeviceId"));

export type LinkedDeviceId = typeof LinkedDeviceId.Type;

/** A Share on its owner's Host (CONTEXT.md: Share). */
export const ShareId = Schema.String.pipe(Schema.brand("ShareId"));

export type ShareId = typeof ShareId.Type;

/** A person, as their Account Server names them: unique only together with the issuer. */
export const PersonId = Schema.String.pipe(Schema.brand("PersonId"));

export type PersonId = typeof PersonId.Type;

/** An Invite, as the Account Server that holds it names it (CONTEXT.md: Invite). */
export const InviteId = Schema.String.pipe(Schema.brand("InviteId"));

export type InviteId = typeof InviteId.Type;

/** A Comment, chosen by the Client that adds it (CONTEXT.md: Comment). */
export const CommentId = Schema.String.pipe(Schema.brand("CommentId"));

export type CommentId = typeof CommentId.Type;

/** An Aside of an Agent Session (CONTEXT.md: Aside), chosen by the Daemon when it opens. */
export const AsideId = Schema.String.pipe(Schema.brand("AsideId"));

export type AsideId = typeof AsideId.Type;

/** One question in an Aside and its answer, chosen by the Daemon on `aside.ask`. */
export const AsideEntryId = Schema.String.pipe(Schema.brand("AsideEntryId"));

export type AsideEntryId = typeof AsideEntryId.Type;

/** A Schedule on its Host (CONTEXT.md: Schedule), chosen by whoever makes it. */
export const ScheduleId = Schema.String.pipe(Schema.brand("ScheduleId"));

export type ScheduleId = typeof ScheduleId.Type;

/** A Schedule as agents and lists name it: `s<n>`, numbered by the Daemon in the order made. */
export const ScheduleShortId = Schema.String.check(Schema.isPattern(/^s[1-9]\d*$/)).pipe(
  Schema.brand("ScheduleShortId")
);

export type ScheduleShortId = typeof ScheduleShortId.Type;

/** A Vulnerability within its Workspace: `V-<n>`, numbered by the Daemon in the order recorded. */
export const VulnerabilityId = Schema.String.check(Schema.isPattern(/^V-[1-9]\d*$/)).pipe(
  Schema.brand("VulnerabilityId")
);

export type VulnerabilityId = typeof VulnerabilityId.Type;

/** A Sweep within its Workspace: `S-<n>`, numbered by the Daemon in the order started. */
export const SweepId = Schema.String.check(Schema.isPattern(/^S-[1-9]\d*$/)).pipe(
  Schema.brand("SweepId")
);

export type SweepId = typeof SweepId.Type;

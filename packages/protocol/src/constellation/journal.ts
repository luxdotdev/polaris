/**
 * What a Constellation's stream Snapshot carries besides the graph: pending proposals,
 * progress notes, unresolved operator messages, digests and handovers, folded by the owner.
 */
import { Schema } from "effect";
import { SessionId, Timestamp, TurnId } from "../ids.ts";
import { MessageAuthority, MessageTarget } from "./commands.ts";
import {
  AttemptId,
  ConstellationNotification,
  Revision,
  StallAudit,
  TaskDefinition,
  TaskProjection,
} from "./domain.ts";

/** A Task proposed by an Attempt and not yet answered. */
export class ConstellationProposal extends Schema.Class<ConstellationProposal>(
  "ConstellationProposal"
)({
  proposalId: Schema.String,
  by: AttemptId,
  task: TaskDefinition,
  at: Timestamp,
}) {}

/** A worker's latest progress note (AttemptProgressed). */
export class AttemptProgress extends Schema.Class<AttemptProgress>("ConstellationAttemptProgress")({
  attemptId: AttemptId,
  note: Schema.String,
  completed: Schema.NullOr(Revision),
  total: Schema.NullOr(Revision),
  at: Timestamp,
}) {}

/** An operator message not yet resolved (delivered). */
export class PendingOperatorMessage extends Schema.Class<PendingOperatorMessage>(
  "ConstellationPendingOperatorMessage"
)({
  id: Schema.String,
  authority: MessageAuthority,
  target: MessageTarget,
  text: Schema.String,
  at: Timestamp,
}) {}

/**
 * One digest (LeadNotified) with the notifications it delivered. `steered` false: Polaris
 * started `turnId` for it. `steered` true: it landed in `turnId`, a Turn already running.
 */
export class ConstellationDigest extends Schema.Class<ConstellationDigest>("ConstellationDigest")({
  turnId: TurnId,
  leadSessionId: SessionId,
  revision: Revision,
  at: Timestamp,
  items: Schema.Array(ConstellationNotification),
  /** Absent from older Daemons and Client folds: read absent as false. */
  steered: Schema.optionalKey(Schema.Boolean),
  /** The stall audit it carried, null when none; absent from an older Daemon, which can't say. */
  audit: Schema.optionalKey(Schema.NullOr(StallAudit)),
}) {}

/** One line of a digest's stall audit as Clients show it; `taskId` null is about the Lead. */
export interface StallLine {
  readonly key: string;
  readonly taskId: string | null;
  readonly text: string;
}

/** A digest's stall audit, a line per Task, in the order the Lead reads them. */
export const stallLines = (
  audit: typeof StallAudit.Encoded | null | undefined,
  attempts: ReadonlyArray<{ readonly id: string; readonly taskId: string }>
): ReadonlyArray<StallLine> =>
  audit == null
    ? []
    : [
        ...(audit.slots ?? []).map((id) => ({
          key: `slot:${id}`,
          taskId: attempts.find((a) => a.id === id)?.taskId ?? id,
          text: "stalled · holds a slot, no turn yet",
        })),
        ...audit.working.map((id) => ({
          key: `working:${id}`,
          taskId: id,
          text: "waiting, not working",
        })),
        ...audit.gates.map((id) => ({
          key: `gate:${id}`,
          taskId: id,
          text: "ready, not dispatched",
        })),
        ...(audit.lead ? [{ key: "lead", taskId: null, text: "nothing in flight" }] : []),
      ];

/** A handover (LeadChanged) and the graph as it stood at the switch (C9's structured part). */
export class ConstellationHandover extends Schema.Class<ConstellationHandover>(
  "ConstellationHandover"
)({
  from: SessionId,
  to: SessionId,
  summary: Schema.String,
  revision: Revision,
  at: Timestamp,
  projections: Schema.Array(TaskProjection),
  inFlight: Schema.Array(AttemptId),
  questions: Schema.Array(ConstellationNotification),
  undelivered: Schema.Array(PendingOperatorMessage),
}) {}

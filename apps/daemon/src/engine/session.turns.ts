import {
  type AgentSession,
  type Attachment,
  type AttemptId,
  DomainEvent,
  harnessTriggered,
  Turn,
  type TurnId,
  type TurnTrigger,
} from "@polaris/protocol";
import { resolveTurnOwner } from "../constellation/liveness/turnOwner.ts";
import { REDACTED } from "../secrets/redaction.ts";
import { lastTurn, workingTurn, type SessionRecord } from "../store/model.ts";
import { childStopPending, CHILD_STOP_PENDING } from "./session.childStop.ts";
import { lastIsAccepted } from "./session.accept.ts";

export const userTurn = (
  session: Pick<AgentSession, "id" | "turnCount" | "model" | "effort" | "serviceTier"> & {
    readonly daybreak?: boolean;
  },
  input: {
    id: TurnId;
    prompt: string;
    attachments: ReadonlyArray<Attachment>;
    at: string;
  }
): Turn =>
  new Turn({
    id: input.id,
    sessionId: session.id,
    index: session.turnCount,
    prompt: input.prompt,
    attachments: [...input.attachments],
    model: session.model,
    effort: session.effort,
    serviceTier: session.serviceTier,
    daybreak: session.daybreak ?? false,
    status: "working",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: input.at,
    endedAt: null,
  });

/** A native start out of Limited belongs to the owner of the quota-stopped Turn. */
export const canAdoptLimitedTurn = (
  record: SessionRecord,
  assigned: AttemptId | null | undefined,
  pinned: AttemptId | null
) => {
  if (assigned === undefined || (assigned !== null && assigned !== pinned)) return false;
  const prior = lastTurn(record);

  if (prior === undefined) return false;
  const owner = resolveTurnOwner(prior);

  return owner.kind === "session" || (owner.kind === "attempt" && owner.attemptId === assigned);
};

/** Turns started by the Harness itself, including background reports and terminal input. */
export const harnessTurn = (
  record: SessionRecord,
  event: { turnId: TurnId; prompt: string; at: string; trigger: TurnTrigger | null }
): DomainEvent | null =>
  (harnessTriggered(event.trigger) &&
    ((record.session.state !== "idle" && record.session.state !== "limited") ||
      workingTurn(record) !== undefined)) ||
  record.turns.some((t) => t.id === event.turnId)
    ? null
    : DomainEvent.cases.TurnStarted.make({
        turn: new Turn({
          id: event.turnId,
          sessionId: record.session.id,
          index: record.session.turnCount,
          prompt: harnessTriggered(event.trigger) ? "[Background task continuation]" : event.prompt,
          trigger: event.trigger,
          attachments: [],
          model: record.session.model,
          effort: record.session.effort,
          serviceTier: record.session.serviceTier,
          daybreak: record.session.daybreak,
          status: "working",
          checkpointBefore: null,
          checkpointAfter: null,
          startedAt: event.at,
          endedAt: null,
        }),
      });

/** Session States that take a new Turn (with no Turn in flight). */
export const takesTurn = (record: SessionRecord): boolean => {
  if (
    childStopPending(record) ||
    workingTurn(record) !== undefined ||
    record.session.worktreeSetup?.status === "running"
  )
    return false;
  const { state } = record.session;

  if (state === "idle" || state === "dormant" || state === "failed" || state === "limited")
    return true;

  // Needs You after a Daemon restart (an Interrupted Turn, nothing pending) takes a new Turn too.
  return state === "needs-you" && record.pending.size === 0;
};

/** The refusal of a Retry whose shell command the log holds only with its secret taken out. */
export const REDACTED_COMMAND =
  "that command held a secret, which Polaris doesn't record; type the command again to run it";

/**
 * A live secret was typed into the Turn's shell command, so the record holds `[secret]` in its
 * place (ADR 0089): running the record would run another command (ENG-1776).
 */
export const commandWasRedacted = (turn: Turn): boolean =>
  turn.shellCommand?.includes(REDACTED) === true;

/** Why a new or continued Turn is refused, in the order the checks read to a user. */
export const turnRefusal = (record: SessionRecord, kind: "send" | "continue" | "retry"): string => {
  const { state } = record.session;

  if (childStopPending(record)) return CHILD_STOP_PENDING;

  if (record.session.worktreeSetup?.status === "running") return "worktree setup is still running";

  const lastEnded = lastTurn(record);
  const last = lastEnded?.status;

  if (kind === "retry" && last !== "failed") return "there is no Failed Turn to retry";

  if (kind === "continue" && last !== "interrupted") {
    return "there is no Interrupted Turn to continue";
  }

  if (kind === "continue" && lastIsAccepted(record)) {
    return "the Interrupted Turn is accepted; send a new Turn instead";
  }

  if (kind === "retry" && takesTurn(record) && lastEnded && commandWasRedacted(lastEnded))
    return REDACTED_COMMAND;

  if (kind !== "send") return `the session is ${state}`;

  if (state === "archived") return "the session is Archived";

  if (state === "in-terminal") return "the session is In Terminal; return it first";

  return `the session is ${state}; wait for the Turn to end`;
};

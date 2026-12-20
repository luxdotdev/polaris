/**
 * What a message to a Polaris Subagent does now (12-5): one mode for its composer and for a
 * failed steer's button, and the retry that acts on it. No React, so the Tear model drives it.
 */
import type { SessionId } from "@polaris/protocol";
import { Data, Match } from "effect";
import { Commands } from "../../../commands.ts";
import type { TurnView } from "../../../store/sessionModel.ts";
import { dispatch, refusalText } from "../dispatch.ts";
import { steerOutgoing } from "../model/outbox.ts";
import { kickOutbox, type OutboxConnection, sendSteer } from "../outboxRunner.ts";
import { claimFailed, dropOutgoing, patchOutgoing, type StagedAttachment } from "../state.ts";

/** Whether the Subagent's Harness steers: the listing's answer, or still being asked. */
export type SteerAbility = "yes" | "no" | "checking";

/** What ↵ does now: a Turn, a steer into the running one, a message queued after it, or nothing. */
export type SubagentSendMode =
  | { readonly kind: "send" | "steer" | "queue" | "checking" }
  | { readonly kind: "away"; readonly reason: string };

export interface SubagentSendInput {
  /** Why nothing sends now (the readiness gate's reason); null when it may. */
  readonly away: string | null;
  /** Its own session works (its SessionState, or its last Turn). */
  readonly working: boolean;
  /** The Host and the Subagent's Harness both steer, or the Harness hasn't said yet. */
  readonly steer: SteerAbility;
  /** A Turn is on its feed, running, to steer into; SessionState can arrive before it. */
  readonly turnRunning: boolean;
}

export const subagentSendMode = (input: SubagentSendInput): SubagentSendMode => {
  if (input.away !== null) return { kind: "away", reason: input.away };

  if (!input.working) return { kind: "send" };

  if (input.steer === "checking") return { kind: "checking" };

  return { kind: input.steer === "yes" && input.turnRunning ? "steer" : "queue" };
};

/** Said on a failed steer's button while its Harness's answer on steering is pending. */
export const STEER_CHECKING = "Checking whether it can be steered…";

/** A failed steer's button: steer again, send it as the next Turn, or wait with why. */
export type SteerRetry = Data.TaggedEnum<{
  Steer: Record<never, never>;
  AsTurn: Record<never, never>;
  Wait: { readonly reason: string };
}>;

export const SteerRetry = Data.taggedEnum<SteerRetry>();

export const steerRetryOf = (mode: SubagentSendMode): SteerRetry =>
  Match.value(mode).pipe(
    Match.when({ kind: "away" }, ({ reason }) => SteerRetry.Wait({ reason })),
    Match.when({ kind: "checking" }, () => SteerRetry.Wait({ reason: STEER_CHECKING })),
    Match.when({ kind: "steer" }, () => SteerRetry.Steer()),
    Match.orElse(() => SteerRetry.AsTurn())
  );

/** The Subagent's own session, where its steers and Turns go. */
export interface SteerAt {
  readonly connection: OutboxConnection;
  readonly hostKey: string;
  /** Its session's `uiKey`, whose outbox holds the steers. */
  readonly key: string;
  readonly session: SessionId;
}

/** Steers `text` into the running Turn `turnId`; `id` sends a failed row again in its place. */
export const steerInto = (
  at: SteerAt,
  turns: ReadonlyArray<TurnView>,
  turnId: string,
  text: string,
  id?: string
) => {
  const entry = steerOutgoing<StagedAttachment>(turns, turnId, text);

  sendSteer(
    at.connection,
    at.hostKey,
    at.key,
    at.session,
    id === undefined ? entry : { ...entry, id }
  );
};

/** "Send as next turn": queued after the running Turn; the runner steps once it settles. */
const sendAsTurn = (at: SteerAt, id: string, text: string) => {
  const command = Commands.SendTurn({
    sessionId: at.session,
    prompt: text,
    attachments: [],
    queue: true,
  });

  void dispatch(at.hostKey, command).then((sent) => {
    if (sent.ok) dropOutgoing(at.key, id);
    else
      patchOutgoing(at.key, id, () => ({
        status: "failed",
        error: refusalText(sent.error, at.hostKey),
        asTurn: false,
      }));
    kickOutbox(at.connection, at.hostKey, at.key, at.session);
  });
};

export interface RetryInput {
  readonly retry: SteerRetry;
  /** The failed row. */
  readonly id: string;
  readonly text: string;
  readonly turns: ReadonlyArray<TurnView>;
  /** At the click: the gate still open in the epoch the render saw. */
  readonly still: () => boolean;
}

/**
 * One retry per click: every check runs before the row is claimed, so a claimed row is always
 * sent and never left sending. False when nothing went.
 */
export const retrySteer = (at: SteerAt, input: RetryInput): boolean => {
  const live = input.turns.at(-1);

  if (!input.still()) return false;

  return SteerRetry.$match(input.retry, {
    Wait: () => false,
    Steer: () => {
      if (live?.turn.status !== "working") return false;

      if (!claimFailed(at.key, input.id, { status: "sending", error: null })) return false;
      steerInto(at, input.turns, live.turn.id, input.text, input.id);

      return true;
    },
    AsTurn: () => {
      if (!claimFailed(at.key, input.id, { status: "sending", error: null, asTurn: true }))
        return false;
      sendAsTurn(at, input.id, input.text);

      return true;
    },
  });
};

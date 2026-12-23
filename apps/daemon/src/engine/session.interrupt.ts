/**
 * Stop in the Session machine (README.md here): the request, its end with no Harness to ask,
 * and what happens when the Harness never answers.
 */
import {
  DomainEvent,
  harnessEntry,
  type HarnessKind,
  type Turn,
  type TurnId,
  TurnItem,
} from "@polaris/protocol";
import { type SessionRecord, workingTurn } from "../store/model.ts";
import { endTurn, withdrawPending } from "./session.events.ts";
import type { SessionInput } from "./session.inputs.ts";
import { type Enqueue, HANDLED, reject, settle } from "./session.settle.ts";
import { childOwnerLost, confirmedChildStop } from "./session.childStop.ts";
import { waitingOnBackgroundWork } from "./session.backgroundTasks.ts";
import { endBackgroundWork } from "./session.subagents.ts";

/** Dormant's reason when the Harness never ended an interrupted Turn and was closed. */
export const INTERRUPT_UNCONFIRMED = "interrupt-unconfirmed";

/** Dormant's reason when a forced Stop restarted the Harness server under the Turn. */
export const INTERRUPT_FORCED = "interrupt-forced";

const ANOTHER_TURN = "that Turn is no longer in flight";

const FORCE_TOO_EARLY =
  "the Harness may still stop this Turn; force is for a Turn that didn't stop";

/** What the Turn says when a forced Stop couldn't restart its Harness server (ENG-1181). */
export const forceStopFailedMessage = (harness: HarnessKind) =>
  `Couldn't restart the ${harnessEntry(harness)?.name ?? harness} server, so this turn is still working. Stop that server yourself to end it.`;

/** What an `Interrupt` command asks for: a forced Stop, and the Turn it names, if any. */
export const stopScope = (command: { readonly force?: boolean; readonly turnId?: TurnId }) => ({
  force: command.force ?? false,
  turnId: command.turnId ?? null,
});

export const stopRequest = (turn: Turn, at: string) =>
  turn.interruptRequestedAt == null
    ? DomainEvent.cases.InterruptRequested.make({
        sessionId: turn.sessionId,
        turnId: turn.id,
        requestedAt: at,
      })
    : null;

/**
 * `Interrupt`: recorded once for the Turn in flight; again while it is pending, nothing.
 * `force` records nothing either, and is refused until the Stop went unconfirmed. An Interrupt
 * that names a Turn is refused when another Turn is the one in flight (ENG-1685).
 */
export const interruptRequested = (
  record: SessionRecord,
  event: { readonly at: string; readonly force: boolean; readonly turnId?: TurnId | null },
  enq: Enqueue
) => {
  const turn = workingTurn(record);

  if (turn === undefined) return reject(enq, "there is no Turn in flight");

  if (event.turnId != null && event.turnId !== turn.id) return reject(enq, ANOTHER_TURN);

  if (event.force)
    return turn.interruptUnconfirmedAt == null ? reject(enq, FORCE_TOO_EARLY) : HANDLED;

  const requested = stopRequest(turn, event.at);

  return requested === null ? HANDLED : settle(enq, record, [requested]);
};

/** End the Turn Interrupted, retaining background work only if its Harness stays attached. */
const endHere = (
  record: SessionRecord,
  turn: Turn,
  at: string,
  enq: Enqueue,
  reason: string | null | false,
  keepHarness = false,
  confirmed = false
) =>
  settle(
    enq,
    record,
    [
      ...(keepHarness || confirmed
        ? confirmedChildStop(record, confirmed)
        : childOwnerLost(record)),
      ...(keepHarness ? [] : endBackgroundWork(record, at)),
      ...withdrawPending(record, "daemon", "Interrupted", keepHarness ? turn.id : undefined),
      endTurn(turn, "interrupted", at),
    ],
    reason === false ? undefined : { state: keepHarness ? "idle" : "dormant", reason }
  );

/** End the undelivered Turn without waiting for a Harness to acknowledge Stop. */
export const interruptUnattended = (
  record: SessionRecord,
  { at, target }: Extract<SessionInput, { type: "turn.interruptUnattended" }>,
  enq: Enqueue,
  withState: boolean
) => {
  const turn = workingTurn(record);

  if (turn === undefined) return HANDLED;

  // Only the delivery path knows this Turn was never sent. An absent attachment is not a witness.
  if (target == null && record.session.subagent !== undefined)
    return settle(enq, record, childOwnerLost(record));

  if (
    target != null &&
    (turn.id !== target.turnId || turn.interruptRequestedAt !== target.requestedAt)
  )
    return HANDLED;

  return endHere(
    record,
    turn,
    at,
    enq,
    withState && null,
    target?.keepHarness,
    target != null && !waitingOnBackgroundWork(record)
  );
};

interface Expired {
  readonly turnId: TurnId;
  readonly requestedAt: string;
  readonly stopped: boolean;
  readonly at: string;
}

/**
 * The Stop of `turnId` asked at `requestedAt` got no answer. A Turn that ended meanwhile, another
 * Turn, or a later Stop of the same Turn is left alone. Where closing the Harness stops its work
 * (`stopped`) the Turn ends here and the Harness is closed; otherwise the Turn keeps working,
 * marked `InterruptUnconfirmed`, so nothing new starts beside work that may still run.
 */
export const interruptExpired = (
  record: SessionRecord,
  event: Expired,
  enq: Enqueue,
  withState: boolean
) => {
  const turn = workingTurn(record);

  if (turn?.id !== event.turnId || turn.interruptRequestedAt !== event.requestedAt) return HANDLED;

  if (!event.stopped) {
    if (turn.interruptUnconfirmedAt != null) return HANDLED;

    return settle(enq, record, [
      DomainEvent.cases.InterruptUnconfirmed.make({
        sessionId: record.session.id,
        turnId: turn.id,
        at: event.at,
      }),
    ]);
  }

  enq.emit({ type: "effect", effect: "stopHarness" });
  const reason = turn.interruptUnconfirmedAt == null ? INTERRUPT_UNCONFIRMED : INTERRUPT_FORCED;

  return endHere(record, turn, event.at, enq, withState && reason, false, true);
};

/**
 * A forced Stop that couldn't restart the Harness server: the Turn stays in flight, and says so
 * in an Error item. A Turn that ended meanwhile, another Turn or a later Stop is left alone.
 */
export const forceStopFailed = (
  record: SessionRecord,
  event: Pick<Expired, "turnId" | "requestedAt">,
  enq: Enqueue
) => {
  const turn = workingTurn(record);

  if (
    turn?.id !== event.turnId ||
    turn.interruptRequestedAt !== event.requestedAt ||
    turn.interruptUnconfirmedAt == null
  )
    return HANDLED;

  return settle(enq, record, [
    DomainEvent.cases.TurnItemCompleted.make({
      sessionId: record.session.id,
      turnId: turn.id,
      subagentId: null,
      item: TurnItem.cases.Error.make({
        id: `force-stop:${turn.id}`,
        message: forceStopFailedMessage(record.session.harness),
      }),
    }),
  ]);
};

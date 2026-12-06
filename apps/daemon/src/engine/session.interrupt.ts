/**
 * Stop in the Session machine (README.md here): the request, its end with no Harness to ask,
 * and what happens when the Harness never answers.
 */
import { DomainEvent, type Turn, type TurnId } from "@polaris/protocol";
import { type SessionRecord, workingTurn } from "../store/model.ts";
import { endTurn, withdrawPending } from "./session.events.ts";
import { type Enqueue, HANDLED, reject, settle } from "./session.settle.ts";
import { endBackgroundWork } from "./session.subagents.ts";

/** Dormant's reason when the Harness never ended an interrupted Turn and was closed. */
export const INTERRUPT_UNCONFIRMED = "interrupt-unconfirmed";

/** Dormant's reason when a forced Stop restarted the Harness server under the Turn. */
export const INTERRUPT_FORCED = "interrupt-forced";

const FORCE_TOO_EARLY =
  "the Harness may still stop this Turn; force is for a Turn that didn't stop";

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
 * `force` records nothing either, and is refused until the Stop went unconfirmed.
 */
export const interruptRequested = (
  record: SessionRecord,
  event: { readonly at: string; readonly force: boolean },
  enq: Enqueue
) => {
  const turn = workingTurn(record);

  if (turn === undefined) return reject(enq, "there is no Turn in flight");

  if (event.force)
    return turn.interruptUnconfirmedAt == null ? reject(enq, FORCE_TOO_EARLY) : HANDLED;

  const requested = stopRequest(turn, event.at);

  return requested === null ? HANDLED : settle(enq, record, [requested]);
};

/** The Turn in flight ends Interrupted here, and the session goes Dormant (`enter`). */
const endHere = (record: SessionRecord, at: string, enq: Enqueue, reason: string | null | false) =>
  settle(
    enq,
    record,
    [
      ...endBackgroundWork(record, at),
      ...withdrawPending(record, "daemon", "Interrupted"),
      endTurn(workingTurn(record)!, "interrupted", at),
    ],
    reason === false ? undefined : { state: "dormant", reason }
  );

/** Interrupt with no Harness running the Turn: end it here (and go Dormant, `withState`). */
export const interruptUnattended = (
  record: SessionRecord,
  at: string,
  enq: Enqueue,
  withState: boolean
) => (workingTurn(record) === undefined ? undefined : endHere(record, at, enq, withState && null));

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

  return endHere(record, event.at, enq, withState && reason);
};

/**
 * Stop in the Session machine (README.md here): the request, its end with no Harness to ask,
 * and its end when the Harness never answers.
 */
import { DomainEvent, type TurnId } from "@polaris/protocol";
import { type SessionRecord, workingTurn } from "../store/model.ts";
import { endTurn, withdrawPending } from "./session.events.ts";
import { type Enqueue, HANDLED, reject, settle } from "./session.settle.ts";
import { endBackgroundWork } from "./session.subagents.ts";

/** Dormant's reason when the Harness never ended an interrupted Turn and was closed. */
export const INTERRUPT_UNCONFIRMED = "interrupt-unconfirmed";

/** `Interrupt`: recorded once for the Turn in flight; again while it is pending, nothing. */
export const interruptRequested = (record: SessionRecord, at: string, enq: Enqueue) => {
  const turn = workingTurn(record);

  if (turn === undefined) return reject(enq, "there is no Turn in flight");

  if (turn.interruptRequestedAt != null) return HANDLED;

  return settle(enq, record, [
    DomainEvent.cases.InterruptRequested.make({
      sessionId: record.session.id,
      turnId: turn.id,
      requestedAt: at,
    }),
  ]);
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

/**
 * The grace ran out with the Stop of `turnId` still pending: end the Turn here and close the
 * Harness. A Turn that ended meanwhile, or another Turn, is left alone.
 */
export const interruptExpired = (
  record: SessionRecord,
  event: { readonly turnId: TurnId; readonly at: string },
  enq: Enqueue,
  withState: boolean
) => {
  const turn = workingTurn(record);

  if (turn?.id !== event.turnId || turn.interruptRequestedAt == null) return HANDLED;
  enq.emit({ type: "effect", effect: "stopHarness" });

  return endHere(record, event.at, enq, withState && INTERRUPT_UNCONFIRMED);
};

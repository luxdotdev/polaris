import { DomainEvent } from "@polaris/protocol";
import { foldSession, type SessionRecord, workingTurn } from "../store/model.ts";
import { waitingOnBackgroundWork } from "./session.backgroundTasks.ts";
import { stopRequest } from "./session.interrupt.ts";

export const CHILD_STOP_PENDING =
  "The Harness has not confirmed that this Subagent's work stopped.";

export const childStopPending = (record: SessionRecord) =>
  record.session.subagent?.stopPending === true;

const nativeWork = (record: SessionRecord) =>
  workingTurn(record) !== undefined || waitingOnBackgroundWork(record);

export const needsChildStop = (record: SessionRecord) =>
  record.session.subagent !== undefined && (childStopPending(record) || nativeWork(record));

const stopChanged = (record: SessionRecord, pending: boolean) =>
  DomainEvent.cases.SessionChildStopChanged.make({ sessionId: record.session.id, pending });

/** Account for work before a synthetic end drops its roster. Detach alone never settles a fence. */
export const childOwnerLost = (record: SessionRecord, ownerStopped = false) => {
  if (ownerStopped) return confirmedChildStop(record, true);

  return !childStopPending(record) && needsChildStop(record) ? [stopChanged(record, true)] : [];
};

/** Commit the fence and the Turn interrupt together, before asking any native owner to stop. */
export const requestChildStop = (record: SessionRecord, at: string) => {
  if (!needsChildStop(record)) return [];
  const turn = workingTurn(record);
  const interrupt = turn === undefined ? null : stopRequest(turn, at);

  return [
    ...(childStopPending(record) ? [] : [stopChanged(record, true)]),
    ...(interrupt === null ? [] : [interrupt]),
  ];
};

/** Only native end reports, cancellation before dispatch, or a proven owner shutdown can confirm. */
export const confirmedChildStop = (record: SessionRecord, stopped: boolean) =>
  stopped && childStopPending(record) ? [stopChanged(record, false)] : [];

/** Fold only an actual Harness end report here: synthetic cleanup on detach/recovery proves nothing. */
export const nativeEndReport = (record: SessionRecord, events: ReadonlyArray<DomainEvent>) => {
  if (!childStopPending(record) || events.length === 0 || !nativeWork(record)) return events;
  const next = foldSession(record.session.id, record, events, record.session.updatedAt);

  return next !== undefined && !nativeWork(next) ? [...events, stopChanged(record, false)] : events;
};

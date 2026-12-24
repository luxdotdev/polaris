/** The Harness ends a Turn, or goes away by its own exit or a crash (README.md here). */
import { DomainEvent, TurnItem } from "@polaris/protocol";
import { lastTurn, type SessionRecord, workingTurn } from "../store/model.ts";
import { endBackgroundWork } from "./session.subagents.ts";
import { childOwnerLost, nativeEndReport } from "./session.childStop.ts";
import { endTurn, withdrawPending } from "./session.events.ts";
import { failureItem, turnEndState } from "./session.failure.ts";
import type { SessionInput } from "./session.inputs.ts";
import { afterTurn, dropQueue } from "./session.queue.ts";
import { type Enqueue, settle } from "./session.settle.ts";

type TurnEndedInput = Extract<SessionInput, { type: "harness.turnEnded" }>;

/** The Turn's end as the Harness reports it; `withState` also leaves Working. */
export const turnEnded = (
  record: SessionRecord,
  event: TurnEndedInput,
  enq: Enqueue,
  withState: boolean
) => {
  const turn = record.turns.find((t) => t.id === event.turnId);

  if (turn === undefined || turn.status !== "working") return undefined;

  const outcome =
    withState && event.limit != null && turn.interruptRequestedAt != null
      ? { ...event, status: "interrupted" as const }
      : event;

  const state = withState ? turnEndState(outcome) : undefined;
  const status = state?.state === "limited" ? "interrupted" : outcome.status;

  const events: Array<DomainEvent> =
    status === "failed"
      ? failureItem(record.session.id, turn, event.error, event.errorRecorded)
      : [];

  if (event.checkpoint !== null) {
    events.push(
      DomainEvent.cases.CheckpointRecorded.make({
        sessionId: record.session.id,
        turnId: turn.id,
        ref: event.checkpoint.ref,
        commit: event.checkpoint.commit,
      })
    );
  }

  events.push(
    ...withdrawPending(record, "harness", "The Turn ended", turn.id),
    endTurn(turn, status, event.at, event.checkpoint)
  );

  // A completed Turn starts the head of the queue, as if sent then; an interrupted one pauses it.
  const next = afterTurn(record, outcome, withState);

  events.push(...next.cancelled);

  if (next.started === null) return settle(enq, record, nativeEndReport(record, events), state);

  enq.emit({ type: "effect", effect: { type: "runQueuedTurn", turnId: next.started.turn.id } });

  return settle(
    enq,
    record,
    [...events, next.started],
    record.session.state === "working" ? undefined : { state: "working" }
  );
};

type ExitedInput = Extract<SessionInput, { type: "harness.exited" }>;

/** The Notice's copy; the reason is the Harness's own. */
const idleCrashMessage = (reason: string) =>
  `The agent stopped while the session was idle: ${reason}. Your next message starts it again.`;

/**
 * The Notice of a crash with no Turn to fail (ENG-1172): an Error item on the last Turn, which
 * keeps its status. `at` keeps a later crash's Notice apart. Nothing before the first Turn.
 */
const idleCrashNotice = (record: SessionRecord, reason: string, at: string): Array<DomainEvent> => {
  const turn = lastTurn(record);

  return turn === undefined
    ? []
    : [
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: record.session.id,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.Error.make({
            id: `exited:${turn.id}:${at}`,
            message: idleCrashMessage(reason.trim().replace(/\.$/, "")),
          }),
        }),
      ];
};

/**
 * Its Turn ends, its requests go, and the session Fails if the Harness crashed or goes Dormant.
 * A crash while Idle failed no Turn: a Notice says so and the session is Dormant.
 */
export const exited = (
  record: SessionRecord,
  event: ExitedInput,
  enq: Enqueue,
  withState: boolean
) => {
  const turn = workingTurn(record);
  const reason = event.error ?? "The Harness exited";
  const failed = turn !== undefined && event.error !== null;
  const idleCrash = record.session.state === "idle" && turn === undefined ? event.error : null;

  const events = [
    ...childOwnerLost(record),
    ...(failed ? failureItem(record.session.id, turn, event.error, event.errorRecorded) : []),
    ...(idleCrash === null ? [] : idleCrashNotice(record, idleCrash, event.at)),
    ...endBackgroundWork(record, event.at),
    ...(turn ? [endTurn(turn, failed ? "failed" : "interrupted", event.at)] : []),
    ...withdrawPending(record, "harness", reason),
    ...dropQueue(record, reason),
  ];

  return settle(
    enq,
    record,
    events,
    !withState
      ? undefined
      : event.error !== null && idleCrash === null
        ? { state: "failed", reason: event.error }
        : { state: "dormant", reason: idleCrash === null ? "harness-exited" : "harness-crashed" }
  );
};

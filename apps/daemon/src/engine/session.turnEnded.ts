import { DomainEvent } from "@polaris/protocol";
import type { SessionRecord } from "../store/model.ts";
import { nativeEndReport } from "./session.childStop.ts";
import { endTurn, withdrawPending } from "./session.events.ts";
import { failureItem, turnEndState } from "./session.failure.ts";
import type { SessionInput } from "./session.inputs.ts";
import { afterTurn } from "./session.queue.ts";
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

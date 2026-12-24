/** The Harness went away, by its own exit or a crash, in the Session machine (README.md here). */
import { DomainEvent, TurnItem } from "@polaris/protocol";
import { lastTurn, type SessionRecord, workingTurn } from "../store/model.ts";
import { endBackgroundWork } from "./session.subagents.ts";
import { childOwnerLost } from "./session.childStop.ts";
import { endTurn, withdrawPending } from "./session.events.ts";
import { failureItem } from "./session.failure.ts";
import type { SessionInput } from "./session.inputs.ts";
import { dropQueue } from "./session.queue.ts";
import { type Enqueue, settle } from "./session.settle.ts";

type ExitedInput = Extract<SessionInput, { type: "harness.exited" }>;

/** The Notice's copy; the reason is the Harness's own. */
export const idleCrashMessage = (reason: string) =>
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

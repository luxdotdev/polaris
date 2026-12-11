/**
 * A firing's handoff (ADR 0145): committed with the Engine's admission of its Turn, settled
 * once the prompt reaches the Harness, or after a restart from the Engine's delivery receipts.
 */
import {
  CommandId,
  DomainEvent,
  type Schedule,
  type ScheduleHandoff,
  type SessionId,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { Dispatch } from "../engine/dispatch.ts";
import { deliveryReceipt } from "../engine/scheduleDelivery.ts";
import type { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { widenedModeRefusal } from "./authority.ts";
import {
  type AdmittedTurn,
  admittedTurn,
  failed,
  type Firing,
  firingSender,
  outcomeEvents,
  preflight,
  sendCommand,
  type Settled,
} from "./firing.ts";
import { emptySchedules } from "./fold.ts";
import type { ScheduleAuthorityPolicy } from "./policy.ts";
import { iso } from "./time.ts";

const bookOf = (model: ReadModel) => model.schedules ?? emptySchedules;

/** The handoff of `turn`, admitted for `firing`; `next` is the Schedule's next firing after it. */
export const handedOff = (
  firing: Firing,
  sessionId: SessionId,
  turn: AdmittedTurn,
  next: string | null,
  retried = false
): DomainEvent =>
  DomainEvent.cases.ScheduleHandedOff.make({
    scheduleId: firing.schedule.id,
    handoff: {
      scheduledFor: iso(firing.scheduledFor),
      manual: firing.manual,
      missed: firing.missed,
      sessionId,
      turnId: turn.turnId,
      retried,
    },
    nextFiringAt: next,
  });

export const firingOf = (schedule: Schedule, handoff: ScheduleHandoff): Firing => ({
  schedule,
  scheduledFor: Date.parse(handoff.scheduledFor),
  missed: handoff.missed,
  manual: handoff.manual,
});

const stillPending = (model: ReadModel, schedule: Schedule, handoff: ScheduleHandoff) =>
  bookOf(model)
    .schedules.get(schedule.id)
    ?.pending.some((h) => h.turnId === handoff.turnId) ?? false;

interface Evidence {
  readonly opening: boolean;
  readonly delivered: boolean;
}

const INTERRUPTED = "The Host restarted while sending it, so whether the agent got it is unknown.";

/** A queued Turn that never started: refused for a widened mode, or dropped by the Host. */
const neverStarted = (model: ReadModel, schedule: Schedule, handoff: ScheduleHandoff) => {
  const widened = Predicate.isTagged(schedule.authority, "Agent")
    ? widenedModeRefusal(model, handoff.sessionId, schedule.authority.permissionMode)
    : null;

  return widened === null
    ? failed("start", "Its queued Turn was cancelled before it started.")
    : failed("revoked", widened);
};

/**
 * How `handoff` stands: an outcome, `retry` (known not sent, after a restart), or null while
 * its Turn is still queued or working without proof of delivery.
 */
export const settle = (
  model: ReadModel,
  schedule: Schedule,
  handoff: ScheduleHandoff,
  evidence: Evidence,
  booting: boolean
): Settled | "retry" | null => {
  const fired: Settled = {
    kind: "fired",
    sessionId: handoff.sessionId,
    turnId: handoff.turnId,
  };

  if (evidence.delivered) return fired;
  const record = model.sessions.get(handoff.sessionId);

  if (record === undefined) return failed("target", "Its session was deleted.");
  const turn = record.turns.find((t) => t.id === handoff.turnId);

  if (turn?.status === "working" || record.queue?.some((q) => q.id === handoff.turnId)) return null;

  // A completed Turn had its prompt, even if the receipt after the send was lost.
  if (turn?.status === "completed") return fired;

  if (booting)
    return evidence.opening || handoff.retried ? failed("interrupted", INTERRUPTED) : "retry";

  return turn === undefined
    ? neverStarted(model, schedule, handoff)
    : failed("start", "Its Turn ended before the message reached the agent.");
};

export interface SettlerDeps {
  readonly store: EventStore["Service"];
  readonly dispatch: Dispatch;
  readonly policy: ScheduleAuthorityPolicy["Service"];
  readonly now: Effect.Effect<number>;
  /** Commits what `decide` makes of the model under the scheduler's write gate. */
  readonly write: (decide: (model: ReadModel) => ReadonlyArray<DomainEvent>) => Effect.Effect<void>;
}

/** Settles every pending handoff; `booting` once at start, after the Engine's recovery. */
export const settlerFor = ({ store, dispatch, policy, now, write }: SettlerDeps) => {
  const has = (id: CommandId) => store.hasCommandReceipt(id, "any").pipe(Effect.orDie);

  const evidence = (handoff: ScheduleHandoff) =>
    Effect.all({
      opening: has(deliveryReceipt("opening", handoff.turnId)),
      delivered: has(deliveryReceipt("delivered", handoff.turnId)),
    });

  const record = (schedule: Schedule, handoff: ScheduleHandoff, outcome: Settled) =>
    write((model) => {
      const current = bookOf(model).schedules.get(schedule.id);

      return current === undefined || !stillPending(model, current, handoff)
        ? []
        : outcomeEvents(current, firingOf(current, handoff), outcome, current.nextFiringAt);
    });

  /** What stops a retry in `model`: its handoff settled, its target gone, or its authority. */
  const retryStop = (model: ReadModel, schedule: Schedule, handoff: ScheduleHandoff) => {
    const current = bookOf(model).schedules.get(schedule.id);

    if (current === undefined || !stillPending(model, current, handoff)) return "settled";
    const gone = preflight(model, { ...firingOf(current, handoff), manual: true });

    if (gone !== null) return gone;
    const refused = policy.check(current, model);

    return refused === null ? null : failed(refused.reason, refused.detail);
  };

  /** Sends a known-undelivered firing once more, into the session it was handed to. */
  const retry = (schedule: Schedule, handoff: ScheduleHandoff) =>
    Effect.gen(function* () {
      const graceMs = schedule.graceSeconds === null ? null : schedule.graceSeconds * 1000;

      if (graceMs !== null && (yield* now) - Date.parse(handoff.scheduledFor) > graceMs)
        return yield* record(schedule, handoff, { kind: "missed" });
      const firing = firingOf(schedule, handoff);
      let stopped: ReturnType<typeof retryStop> = null;

      yield* dispatch({
        // Derived from the first Turn, so a second restart can't send it again.
        commandId: CommandId.make(`schedule:${schedule.id}:retry:${handoff.turnId}`),
        command: sendCommand(firing, handoff.sessionId),
        ...firingSender(firing),
        admit: (model) => {
          stopped = retryStop(model, schedule, handoff);

          return stopped === null ? null : `Schedule ${schedule.shortId} no longer fires now.`;
        },
        also: (model, events) => {
          const turn = admittedTurn(events, handoff.sessionId);
          const next = bookOf(model).schedules.get(schedule.id)?.nextFiringAt ?? null;

          return turn === null ? [] : [handedOff(firing, handoff.sessionId, turn, next, true)];
        },
      }).pipe(
        Effect.catch((error) => {
          const stop: ReturnType<typeof retryStop> = stopped;

          if (stop === "settled") return Effect.void;

          return record(schedule, handoff, stop ?? failed("start", error.message));
        })
      );
    });

  const settleOne = (
    model: ReadModel,
    schedule: Schedule,
    handoff: ScheduleHandoff,
    booting: boolean
  ) =>
    Effect.gen(function* () {
      const decision = settle(model, schedule, handoff, yield* evidence(handoff), booting);

      if (decision === null) return;

      if (decision === "retry") return yield* retry(schedule, handoff);
      yield* record(schedule, handoff, decision);
    });

  /**
   * Settles every pending handoff. `boot` holds the Turns pending when the Daemon started:
   * only those had a restart in between, so only they may be sent again.
   */
  const settleAll = (boot: ReadonlySet<string> = new Set()) =>
    Effect.gen(function* () {
      const model = yield* store.model;

      const pending = [...bookOf(model).schedules.values()].flatMap((schedule) =>
        schedule.pending.map((handoff) => ({ schedule, handoff }))
      );

      yield* Effect.forEach(
        pending,
        ({ schedule, handoff }) => settleOne(model, schedule, handoff, boot.has(handoff.turnId)),
        { discard: true }
      );
    });

  return { settleAll };
};

/** The Turns of every handoff pending in `model`. */
export const pendingTurns = (model: ReadModel): ReadonlySet<string> =>
  new Set(
    [...bookOf(model).schedules.values()].flatMap((schedule) =>
      schedule.pending.map((handoff) => handoff.turnId)
    )
  );

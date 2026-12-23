/** Admission and evidence-only settlement of a Schedule firing (ADR 0145). */
import {
  DomainEvent,
  type Schedule,
  type ScheduleHandoff,
  scheduleHandoffId,
  type SessionId,
  type SessionPlacement,
  type TurnId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { deliveryReceipt } from "../engine/scheduleDelivery.ts";
import type { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { MODE_WIDENED } from "./authority.ts";
import { firstDue } from "./due.ts";
import { type AdmittedTurn, failed, type Firing, outcomeEvents, type Settled } from "./firing.ts";
import { emptySchedules } from "./fold.ts";
import { iso } from "./time.ts";

const bookOf = (model: ReadModel) => model.schedules ?? emptySchedules;

export const handedOff = (
  firing: Firing,
  sessionId: SessionId,
  turn: AdmittedTurn,
  message: string,
  placement: SessionPlacement | null,
  nextFiringAt: string | null
): DomainEvent =>
  DomainEvent.cases.ScheduleHandedOff.make({
    scheduleId: firing.schedule.id,
    handoff: {
      firingId: firing.firingId,
      scheduledFor: firing.scheduledFor,
      manual: firing.manual,
      missed: firing.missed,
      sessionId,
      turnId: turn.turnId,
      message,
      placement,
      // Older Clients that announced `schedules` require this field.
      retried: false,
    },
    nextFiringAt,
  });

const INTERRUPTED = "The Host restarted while sending it, so whether the agent got it is unknown.";

interface SettlerDeps {
  readonly store: EventStore["Service"];
  readonly write: (decide: (model: ReadModel) => ReadonlyArray<DomainEvent>) => Effect.Effect<void>;
  /** `Engine.confirmingDelivery`: the prompt was sent and its receipt is being written. */
  readonly confirming: (turnId: TurnId) => boolean;
}

/** Look up a dropped queued Turn's committed reason, not the current Schedule or permission mode. */
const cancelled = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  handoff: ScheduleHandoff,
  upTo: number
) {
  const events = yield* store
    .readEvents({
      sessionId: handoff.sessionId,
      after: 0,
      upTo,
      eventTypes: ["QueuedTurnCancelled"],
    })
    .pipe(Effect.orDie);

  for (const { event } of events) {
    if (!DomainEvent.guards.QueuedTurnCancelled(event) || event.turnId !== handoff.turnId) continue;
    const detail = event.reason ?? "Its queued Turn was cancelled before it started.";

    return failed(detail.startsWith(MODE_WIDENED) ? "revoked" : "start", detail);
  }

  return null;
});

const decision = Effect.fnUntraced(function* (
  { store, confirming }: SettlerDeps,
  model: ReadModel,
  handoff: ScheduleHandoff,
  booting: boolean
): Effect.fn.Return<Settled | null> {
  const { sessionId, turnId } = handoff;
  const record = model.sessions.get(sessionId);
  const queued = record?.queue?.some((q) => q.id === turnId);

  // The in-memory model retains only the most recent Turns.
  const turn =
    record?.turns.find((t) => t.id === turnId) ??
    (queued ? null : yield* store.readTurn({ sessionId, turnId }).pipe(Effect.orDie));

  // Read before the receipts: one committed in between is then found by the lookups below.
  const sending = confirming(turnId);

  const received = (stage: "started" | "delivered") =>
    store.hasCommandReceipt(deliveryReceipt(stage, turnId), "success").pipe(Effect.orDie);

  if (
    turn?.status === "completed" ||
    (yield* received("delivered")) ||
    (yield* received("started"))
  )
    return { kind: "fired", sessionId, turnId };

  // The receipt's own signal settles it, whether or not the write succeeds.
  if (sending) return null;

  if (
    turn?.status === "failed" ||
    (turn?.status === "interrupted" && turn.interruptRequestedAt != null)
  )
    return failed("start", "Its Turn ended before the message reached the agent.");

  if (turn === null && !queued) {
    const stopped = yield* cancelled(store, handoff, model.sequence);

    if (stopped !== null) return stopped;
  }

  if (booting) return failed("interrupted", INTERRUPTED);

  if (record === undefined) return failed("target", "Its session was deleted.");

  return turn?.status === "interrupted"
    ? failed("start", "Its Turn ended before the message reached the agent.")
    : null;
});

/** Leave an unreadable rule for the timer's per-Schedule invalid pause, not a startup failure. */
const nextOnSettlement = (current: Schedule, manual: boolean) => {
  if (manual) return current.nextFiringAt;

  try {
    const next = firstDue(current);

    return next === null ? null : iso(next);
  } catch {
    return current.nextFiringAt;
  }
};

/** Settles each pending firing once. No path from this service can start or send a Turn. */
export const settlerFor = (deps: SettlerDeps) => {
  const { store, write } = deps;

  const record = (id: Schedule["id"], handoff: ScheduleHandoff, outcome: Settled) =>
    write((model) => {
      const current = bookOf(model).schedules.get(id);
      const firingId = scheduleHandoffId(handoff);

      if (!current?.pending.some((h) => scheduleHandoffId(h) === firingId)) return [];

      return outcomeEvents(
        current,
        { ...handoff, firingId },
        outcome,
        nextOnSettlement(current, handoff.manual)
      );
    });

  const settleAll = Effect.fnUntraced(function* (boot: ReadonlySet<string> = new Set()) {
    const model = yield* store.model;

    for (const schedule of bookOf(model).schedules.values()) {
      for (const handoff of schedule.pending) {
        const outcome = yield* decision(deps, model, handoff, boot.has(scheduleHandoffId(handoff)));

        if (outcome !== null) yield* record(schedule.id, handoff, outcome);
      }
    }
  });

  return { settleAll };
};

/** Only firings pending at startup are settled under the restart rule. */
export const pendingFirings = (model: ReadModel): ReadonlySet<string> =>
  new Set([...bookOf(model).schedules.values()].flatMap((s) => s.pending.map(scheduleHandoffId)));

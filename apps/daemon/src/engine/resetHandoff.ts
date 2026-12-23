import { DomainEvent, type EventEnvelope, type SessionId, type TurnId } from "@polaris/protocol";
import { Duration, Effect, Fiber, Option } from "effect";
import { workingTurn } from "../store/model.ts";
import { DEFAULT_INTERRUPT_GRACE, type EngineRuntime } from "./runtime.ts";

/** How long an automatic Continue may take to reach its Harness (ADR 0130). */
const RESET_HANDOFF_TIMEOUT = Duration.minutes(2);

export const RESET_HANDOFF_FAILED =
  "The automatic Continue did not reach the Harness within 2 minutes";

type Runtime = EngineRuntime["Service"];

/** The Harness may hold the prompt: ask it to stop, then close it unless a newer Turn uses it. */
const closeHung = Effect.fnUntraced(function* (rt: Runtime, sessionId: SessionId) {
  const entry = rt.live.get(sessionId);

  if (entry === undefined) return;
  yield* entry.session.interrupt.pipe(
    Effect.timeoutOption(rt.config.interruptGrace ?? DEFAULT_INTERRUPT_GRACE),
    Effect.catch((error) =>
      Effect.logWarning(`Interrupting ${sessionId} after its handoff failed`, error)
    )
  );
  const record = (yield* rt.store.model).sessions.get(sessionId);

  if (rt.live.get(sessionId) === entry && record !== undefined && workingTurn(record) === undefined)
    yield* rt.stopHarness(sessionId);
});

const failHandoff = Effect.fnUntraced(function* (
  rt: Runtime,
  sessionId: SessionId,
  turnId: TurnId
) {
  yield* Effect.logWarning(`Reset Continue handoff timed out for ${sessionId}`);

  // Only the continued Turn, still working, fails; one that ended meanwhile is left alone.
  const result = yield* rt.signal(sessionId, {
    type: "session.fail",
    message: RESET_HANDOFF_FAILED,
    at: yield* rt.now,
    delivery: { turnId, currentOwner: true, uncertain: true },
  });

  if ("envelopes" in result && result.envelopes.length > 0)
    yield* closeHung(rt, sessionId).pipe(
      Effect.catchCause((cause) =>
        Effect.logError(`closing ${sessionId} after its handoff failed`, cause)
      ),
      Effect.forkIn(rt.engineScope)
    );
});

/**
 * Wait for a reset Continue's handoff up to its deadline, then fail the Turn, so its worker slot
 * and the reset permit are free even when the Harness never answers or can't be interrupted.
 */
export const awaitResetHandoff = Effect.fnUntraced(function* (
  rt: Runtime,
  sessionId: SessionId,
  envelopes: ReadonlyArray<EventEnvelope>,
  handoff: Effect.Effect<void>
) {
  const fiber = yield* Effect.forkIn(handoff, rt.engineScope);

  const finished = yield* Fiber.join(fiber).pipe(
    Effect.timeoutOption(RESET_HANDOFF_TIMEOUT),
    Effect.onInterrupt(() => Fiber.interrupt(fiber))
  );

  if (Option.isSome(finished)) return;
  // Not awaited: an uninterruptible handoff must not hold the permit.
  yield* Effect.forkIn(Fiber.interrupt(fiber), rt.engineScope, { startImmediately: true });
  const turn = envelopes.map((e) => e.event).find(DomainEvent.guards.TurnStarted)?.turn;

  if (turn !== undefined)
    yield* failHandoff(rt, sessionId, turn.id).pipe(
      Effect.catchCause((cause) =>
        Effect.logError(`failing the hung Continue of ${sessionId} failed`, cause)
      )
    );
});

import { Cause, Effect, Inspectable, Result } from "effect";
import type { SessionId, TurnId } from "@polaris/protocol";
import { HarnessError, type TurnInput, type TurnDelivery } from "../harness/HarnessDriver.ts";
import { workingTurn } from "../store/model.ts";
import { liveRedaction, logRedactedError } from "../secrets/liveRedaction.ts";
import type { EngineRuntime, LiveHarness } from "./runtime.ts";
import { subagentTurnRefusal } from "./sessionGrantPolicy.ts";
import type { TurnToRun } from "./supervisor.ts";

type Target = { readonly sessionId: SessionId; readonly turnId: TurnId };

/**
 * Whether a send's outcome still belongs to this attachment. `definitive` (a prompt that was
 * never submitted) holds across a connection the send itself replaced.
 */
export const deliveryOwner = (
  rt: EngineRuntime["Service"],
  id: SessionId,
  entry = rt.live.get(id)
) => {
  const owner = entry?.session.restartServer?.()?.owner;

  return (definitive: boolean = false) =>
    rt.live.get(id) === entry &&
    !entry?.stopping &&
    (definitive || entry?.session.restartServer?.()?.owner === owner);
};

/** Ends an undelivered Turn. A Harness's refusal may quote what was typed, so it is redacted. */
export const failDelivery = Effect.fnUntraced(function* (
  rt: EngineRuntime["Service"],
  target: Target,
  message: string,
  current: () => boolean,
  uncertain: boolean = false
) {
  const at = yield* rt.now;
  yield* rt.signalWith(target.sessionId, () => ({
    type: "session.fail",
    message: liveRedaction()?.text(message) ?? message,
    at,
    delivery: { turnId: target.turnId, currentOwner: current(), uncertain },
  }));
});

/** A failed send is not proof that the server rejected the prompt. */
export const sendPrompt = Effect.fnUntraced(function* (
  rt: EngineRuntime["Service"],
  sessionId: SessionId,
  entry: LiveHarness,
  input: TurnInput,
  delivery?: TurnDelivery,
  keepHarness: boolean = false
) {
  const current = deliveryOwner(rt, sessionId, entry);

  const result = yield* Effect.suspend(() => entry.session.sendTurn(input, delivery)).pipe(
    Effect.catchDefect(
      (cause) =>
        new HarnessError({
          harness: entry.driver.kind,
          message: Inspectable.toStringUnknown(cause),
          cause,
        })
    ),
    Effect.result
  );

  if (Result.isSuccess(result)) return true;
  const error = result.failure;
  const target = { sessionId, turnId: input.turnId };

  if (error.reconnectStopped) {
    yield* stopUndelivered(rt, target, keepHarness, current);
  } else {
    const definitive = error.notSubmitted === true;

    yield* failDelivery(rt, target, error.message, () => current(definitive), !definitive).pipe(
      Effect.catchTag("ServiceError", (error) =>
        logRedactedError(`recording failed delivery to ${sessionId} failed`)(Cause.fail(error))
      )
    );
  }

  return false;
});

export const stopUndelivered = (
  rt: EngineRuntime["Service"],
  { sessionId, turnId }: Target,
  keepHarness: boolean,
  current = deliveryOwner(rt, sessionId)
) =>
  Effect.gen(function* () {
    const record = (yield* rt.store.model).sessions.get(sessionId);
    const turn = record && workingTurn(record);
    const requestedAt = turn?.interruptRequestedAt;

    if (turn?.id !== turnId || requestedAt == null || !current()) return false;

    if (!keepHarness) yield* rt.stopHarness(sessionId);
    yield* rt.signal(sessionId, {
      type: "turn.interruptUnattended",
      target: { turnId, requestedAt, keepHarness },
      at: yield* rt.now,
    });

    return true;
  });

export const blocksDelivery = (
  rt: EngineRuntime["Service"],
  entry: LiveHarness,
  input: TurnToRun,
  delivery: TurnDelivery,
  wasLive: boolean
) =>
  Effect.gen(function* () {
    if (input.steerExisting === true)
      return entry.subagentMode !== undefined && !(yield* delivery.canDeliver);

    const model = yield* rt.store.model;
    const record = model.sessions.get(input.sessionId);
    const turn = record && workingTurn(record);

    if (record === undefined || turn?.id !== input.turnId) return true;

    if (turn.interruptRequestedAt != null) {
      yield* stopUndelivered(rt, input, wasLive);

      return true;
    }

    const refusal = subagentTurnRefusal(model, record);

    if (refusal === null) return false;
    yield* failDelivery(rt, input, refusal, deliveryOwner(rt, input.sessionId, entry));

    return true;
  });

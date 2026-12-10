import { Effect } from "effect";
import type { TurnDelivery } from "../harness/HarnessDriver.ts";
import { workingTurn } from "../store/model.ts";
import type { EngineRuntime, LiveHarness } from "./runtime.ts";
import { subagentTurnRefusal } from "./sessionGrantPolicy.ts";
import type { TurnToRun } from "./supervisor.ts";

export const stopUndelivered = (
  rt: EngineRuntime["Service"],
  { sessionId, turnId }: TurnToRun,
  keepHarness: boolean
) =>
  Effect.gen(function* () {
    const record = (yield* rt.store.model).sessions.get(sessionId);
    const turn = record && workingTurn(record);
    const requestedAt = turn?.interruptRequestedAt;

    if (turn?.id !== turnId || requestedAt == null) return false;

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
    yield* rt.failSession(input.sessionId, refusal);

    return true;
  });

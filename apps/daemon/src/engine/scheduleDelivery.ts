/**
 * How far a Schedule's Turn got toward its Harness (ADR 0145): opening, a start reported
 * by the Harness, or a confirmed send. The scheduler reads these receipts after a restart.
 */
import { CommandId, type SessionId, type Turn, type TurnId } from "@polaris/protocol";
import { Effect, Predicate, PubSub } from "effect";
import type { HarnessEvent } from "../harness/HarnessDriver.ts";
import type { EngineRuntime } from "./runtime.ts";

export type DeliveryStage = "opening" | "started" | "delivered";

/** The receipt of `stage` for a Schedule's Turn, in the reserved `schedule` namespace. */
export const deliveryReceipt = (stage: DeliveryStage, turnId: TurnId): CommandId =>
  CommandId.make(`schedule:delivery:${stage}:${turnId}`);

/**
 * Records `stage` for `turn` if a Schedule sent it. A failed `opening` write fails the
 * delivery, so a Turn is never sent without it. A lost positive receipt can't prove delivery.
 */
export const markDelivery = (rt: EngineRuntime["Service"], turn: Turn, stage: DeliveryStage) => {
  if (!Predicate.isTagged(turn.actor, "Schedule")) return Effect.void;

  const written = rt.store.commit({
    commandId: deliveryReceipt(stage, turn.id),
    internalReceipt: "schedule",
    recordRejection: false,
    decide: () => Effect.succeed([]),
  });

  return stage === "opening"
    ? Effect.asVoid(written)
    : written.pipe(Effect.andThen(PubSub.publish(rt.scheduleDeliveries, turn.id)), Effect.ignore);
};

/** Credit only the Turn id reported by the Harness, never the one inferred by the session machine. */
export const markReportedStart = Effect.fnUntraced(function* (
  rt: EngineRuntime["Service"],
  sessionId: SessionId,
  event: Extract<HarnessEvent, { _tag: "TurnStarted" }>
) {
  const record = (yield* rt.store.model).sessions.get(sessionId);

  if (record === undefined) return;
  const { harness } = record.session;

  // Claude and the ACP drivers announce local reservations before submitting their prompts.
  if (harness !== "codex" && harness !== "opencode" && harness !== "bench") return;
  const admitted = record.turns.find((turn) => turn.id === event.turnId);

  if (admitted !== undefined) yield* markDelivery(rt, admitted, "started");
});

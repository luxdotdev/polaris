/**
 * How far a Schedule's Turn got toward its Harness (ADR 0145): a receipt before the Harness
 * opens and one after the prompt is sent, which the scheduler reads after a restart.
 */
import { CommandId, type Turn, type TurnId } from "@polaris/protocol";
import { Effect, Predicate, PubSub } from "effect";
import type { EngineRuntime } from "./runtime.ts";

export type DeliveryStage = "opening" | "delivered";

/** The receipt of `stage` for a Schedule's Turn, in the reserved `schedule` namespace. */
export const deliveryReceipt = (stage: DeliveryStage, turnId: TurnId): CommandId =>
  CommandId.make(`schedule:delivery:${stage}:${turnId}`);

/**
 * Records `stage` for `turn` if a Schedule sent it. A failed `opening` write fails the
 * delivery, so a Turn is never sent without it; a lost `delivered` reads as uncertain.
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

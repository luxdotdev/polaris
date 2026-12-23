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
 * While a positive one is written its Turn is in `confirmingDeliveries`, so a Turn that ends
 * meanwhile isn't settled as never sent (ENG-1578); the publish after it settles either way.
 */
export const markDelivery = (rt: EngineRuntime["Service"], turn: Turn, stage: DeliveryStage) => {
  if (!Predicate.isTagged(turn.actor, "Schedule")) return Effect.void;

  const written = rt.store.commit({
    commandId: deliveryReceipt(stage, turn.id),
    internalReceipt: "schedule",
    recordRejection: false,
    decide: () => Effect.succeed([]),
  });

  if (stage === "opening") return Effect.asVoid(written);

  return Effect.suspend(() => {
    rt.confirmingDeliveries.add(turn.id);

    return written.pipe(
      Effect.ignore,
      Effect.ensuring(
        Effect.suspend(() => {
          rt.confirmingDeliveries.delete(turn.id);

          return PubSub.publish(rt.scheduleDeliveries, turn.id);
        })
      )
    );
  });
};

/** Records `turn` delivered once `send` says it was; a Stop in between can't lose the receipt. */
export const recordSend = <E, R>(
  rt: EngineRuntime["Service"],
  turn: Turn,
  send: Effect.Effect<boolean, E, R>
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(restore(send), (sent) =>
      sent ? markDelivery(rt, turn, "delivered") : Effect.void
    )
  );

/** Credit only the Turn id reported by the Harness, never the one inferred by the session machine. */
export const markReportedStart = Effect.fnUntraced(function* (
  rt: EngineRuntime["Service"],
  sessionId: SessionId,
  event: Extract<HarnessEvent, { _tag: "TurnStarted" }>
) {
  const record = (yield* rt.store.model).sessions.get(sessionId);

  if (record === undefined) return;
  const { harness } = record.session;

  // Claude and the ACP drivers announce local reservations before submitting their prompts, and
  // Codex may report a Turn typed in its TUI under the one being sent (ENG-1578): only its send counts.
  if (harness !== "opencode" && harness !== "bench") return;
  const admitted = record.turns.find((turn) => turn.id === event.turnId);

  if (admitted !== undefined) yield* markDelivery(rt, admitted, "started");
});

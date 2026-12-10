import { Effect } from "effect";
import { HarnessError, type TurnDelivery } from "../HarnessDriver.ts";
import { requestCompat } from "./compat.ts";
import type { DaybreakTurnStart } from "./daybreak.ts";
import type { RpcConnection } from "./RpcConnection.ts";
import { withStartupMemory } from "./startupMemory.ts";

export const beforeTurnDelivery = (delivery: TurnDelivery | undefined) =>
  delivery?.stopRequested.pipe(
    Effect.flatMap((stopped) =>
      stopped
        ? new HarnessError({
            harness: "codex",
            message: "Stopped before delivering the Turn to Codex",
            reconnectStopped: true,
          })
        : Effect.void
    )
  ) ?? Effect.void;

export const requestTurnStart = (
  conn: RpcConnection,
  params: DaybreakTurnStart,
  readMemory: Effect.Effect<string | undefined>,
  delivery: TurnDelivery | undefined
) => {
  const { approvalsReviewer: _reviewer, effort: _effort, ...older } = params;

  return Effect.flatMap(readMemory, (markdown) =>
    Effect.andThen(
      beforeTurnDelivery(delivery),
      requestCompat(conn, "turn/start", withStartupMemory(params, markdown), older)
    )
  );
};

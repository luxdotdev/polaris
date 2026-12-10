import { Effect } from "effect";
import { HarnessError, type TurnDelivery, type TurnInput } from "../HarnessDriver.ts";
import { requestCompat } from "./compat.ts";
import type { DaybreakTurnStart } from "./daybreak.ts";
import { type policyFor, sandboxPolicyFor } from "./mapping.ts";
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

export const turnStartParams = (options: {
  threadId: string;
  input: DaybreakTurnStart["input"];
  policy: ReturnType<typeof policyFor>;
  readOnly: boolean | undefined;
  cyberAccessProgram: NonNullable<DaybreakTurnStart["cyberAccessProgram"]> | null;
  chosen: Pick<TurnInput, "model" | "effort" | "serviceTier">;
}): DaybreakTurnStart => {
  const { threadId, input, policy, readOnly, cyberAccessProgram, chosen } = options;

  const params: DaybreakTurnStart = {
    threadId,
    input,
    approvalPolicy: policy.approvalPolicy,
    approvalsReviewer: policy.approvalsReviewer,
  };

  // A legacy sandbox would replace a read-only thread's profile for good.
  if (readOnly !== true) params.sandboxPolicy = sandboxPolicyFor(policy.sandbox);

  if (cyberAccessProgram !== null) params.cyberAccessProgram = cyberAccessProgram;

  if (chosen.model !== null) params.model = chosen.model;

  if (chosen.effort !== null) params.effort = chosen.effort;

  if (chosen.serviceTier != null) params.serviceTier = chosen.serviceTier;

  return params;
};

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

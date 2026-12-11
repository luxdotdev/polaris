import type { PermissionMode, TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import { HarnessError, type TurnDelivery, type TurnInput } from "../HarnessDriver.ts";
import type { DaybreakTurnStart } from "./daybreak.ts";
import type { CyberAccessProgram } from "./generated/v2/CyberAccessProgram.ts";
import { policyFor, sandboxPolicyFor } from "./mapping.ts";

/** Refuses to deliver a Turn whose Stop arrived while it was being prepared. */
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

/** The Model, effort and service tier one Turn was sent with. */
export type Chosen = Pick<TurnInput, "model" | "effort" | "serviceTier">;

/**
 * One Turn start at a time (ENG-1470): taken before any yield, released only by the
 * start that took it, so a late finish can never free the next start's slot.
 */
export class TurnStartGuard {
  private holder: TurnId | null = null;

  get busy(): boolean {
    return this.holder !== null;
  }

  take(turnId: TurnId): boolean {
    if (this.holder !== null) return false;
    this.holder = turnId;

    return true;
  }

  release(turnId: TurnId): void {
    if (this.holder === turnId) this.holder = null;
  }
}

/** What every Turn of one session starts with. */
export interface TurnStartBase {
  readonly threadId: string;
  readonly readOnly: boolean | undefined;
}

export interface TurnStartRequest {
  readonly input: DaybreakTurnStart["input"];
  readonly permissionMode: PermissionMode;
  readonly cyberAccessProgram: CyberAccessProgram | null;
  readonly pick: Chosen;
}

/** `turn/start`'s params, and the `older` ones a Codex without the newer fields takes. */
export const turnStartParams = (base: TurnStartBase, request: TurnStartRequest) => {
  const { pick } = request;
  const policy = policyFor(request.permissionMode, base.readOnly);

  const params: DaybreakTurnStart = {
    threadId: base.threadId,
    input: request.input,
    approvalPolicy: policy.approvalPolicy,
    approvalsReviewer: policy.approvalsReviewer,
  };

  // Kept in `older` too: a Daybreak Turn is refused rather than run without it.
  if (request.cyberAccessProgram !== null) params.cyberAccessProgram = request.cyberAccessProgram;

  // A legacy policy here would replace a read-only thread's profile for good.
  if (base.readOnly !== true) params.sandboxPolicy = sandboxPolicyFor(policy.sandbox);

  // Codex keeps a Turn's overrides for the thread's later Turns; null leaves them as they are.
  if (pick.model !== null) params.model = pick.model;

  if (pick.effort !== null) params.effort = pick.effort;

  if (pick.serviceTier != null) params.serviceTier = pick.serviceTier;

  const { approvalsReviewer: _reviewer, effort: _effort, ...older } = params;

  return { params, older };
};

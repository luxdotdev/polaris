/** What a Loop check reads on this Host: the user's Trust and the lead branch's checkout. */
import { Effect, Layer } from "effect";
import { WorktreeSetupTrust } from "../setup/trust.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { LOOP_CHECK_TIMEOUT_MS, LoopChecks } from "./check.ts";

export const loopChecksLayer = Layer.effect(
  LoopChecks,
  Effect.gen(function* () {
    const trust = yield* WorktreeSetupTrust;
    const worktrees = yield* ConstellationWorktrees;

    return {
      trusted: (graph) =>
        trust.require(graph.workspaceId).pipe(
          Effect.as(true),
          Effect.catchTag("WorktreeSetupUntrusted", () => Effect.succeed(false))
        ),
      checkout: (graph, leadPath) =>
        worktrees.gate(graph, leadPath).pipe(
          Effect.map((placed) => placed.worktree),
          Effect.mapError((error) => error.message)
        ),
      // The vulnerability store (ADR 0123) supplies this once it lands on this Host.
      count: () => Effect.succeed(null),
      timeoutMs: LOOP_CHECK_TIMEOUT_MS,
    };
  })
);

/** What a Loop check reads on this Host: Trust, the lead branch's checkout and the Vulnerabilities. */
import { Effect, Layer } from "effect";
import { gitText } from "../../git/git.ts";
import { EventStore } from "../../store/EventStore.ts";
import { listed } from "../../store/vulnerabilities.ts";
import { WorktreeSetupTrust } from "../setup/trust.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { countOpen, LOOP_CHECK_TIMEOUT_MS, LoopChecks } from "./check.ts";

export const loopChecksLayer = Layer.effect(
  LoopChecks,
  Effect.gen(function* () {
    const trust = yield* WorktreeSetupTrust;
    const worktrees = yield* ConstellationWorktrees;
    const store = yield* EventStore;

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
      head: (path) =>
        Effect.tryPromise(() => gitText(path, ["rev-parse", "HEAD"])).pipe(
          Effect.orElseSucceed(() => null)
        ),
      // The Workspace's book in the read model (ADR 0123); a Workspace with none has no open one.
      count: (graph, of) =>
        store.model.pipe(
          Effect.map((model) => {
            const book = model.vulnerabilities?.get(graph.workspaceId);

            return countOpen(book === undefined ? [] : listed(book), of);
          })
        ),
      timeoutMs: LOOP_CHECK_TIMEOUT_MS,
    };
  })
);

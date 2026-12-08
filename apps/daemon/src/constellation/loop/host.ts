/** What a Loop check reads on this Host: the lead branch's checkout and the Vulnerabilities. */
import { Effect, Layer } from "effect";
import { gitText } from "../../git/git.ts";
import { EventStore } from "../../store/EventStore.ts";
import { emptyBook, listed } from "../../store/vulnerabilities.ts";
import { checkoutOf, loopBook, inLoop, leadWorktree } from "../../vulnerabilities/scope.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { countOpen, LOOP_CHECK_TIMEOUT_MS, LoopChecks } from "./check.ts";

export const loopChecksLayer = Layer.effect(
  LoopChecks,
  Effect.gen(function* () {
    const worktrees = yield* ConstellationWorktrees;
    const store = yield* EventStore;

    return {
      checkout: (graph, leadPath) =>
        worktrees.gate(graph, leadPath).pipe(
          Effect.map((placed) => placed.worktree),
          Effect.mapError((error) => error.message)
        ),
      head: (path) =>
        Effect.tryPromise(() => gitText(path, ["rev-parse", "HEAD"])).pipe(
          Effect.orElseSucceed(() => null)
        ),
      count: (graph, of, taskId) =>
        store.model.pipe(
          Effect.map((model) => {
            const all = model.vulnerabilities?.get(graph.workspaceId) ?? emptyBook;
            const worktree = leadWorktree(model, graph);

            const scope = checkoutOf(model, graph.workspaceId, worktree);

            return countOpen(listed(loopBook(all, scope, inLoop(graph, taskId))), of);
          })
        ),
      timeoutMs: LOOP_CHECK_TIMEOUT_MS,
    };
  })
);

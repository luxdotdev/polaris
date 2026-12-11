/** What a Loop check reads on this Host: the lead branch's checkout and the Vulnerabilities. */
import { type Constellation, LoopReading, type TaskId } from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { gitText } from "../../git/git.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import { emptyBook, listed, type VulnerabilityBook } from "../../store/vulnerabilities.ts";
import { loopBaseline, loopCountBasis } from "../../vulnerabilities/baseline.ts";
import { loopAttribution } from "../../vulnerabilities/loopAttribution.ts";
import {
  checkoutOf,
  countsInLoop,
  leadWorktree,
  loopBook,
  sameCheckout,
} from "../../vulnerabilities/scope.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import {
  countOpen,
  type CountReading,
  leadDismissals,
  LOOP_CHECK_TIMEOUT_MS,
  LoopChecks,
} from "./check.ts";
import { loopOf } from "./model.ts";

/** What this Loop's readings listed as its Lead's dismissals, newest reading first. */
const earlierDismissals = (graph: Constellation, taskId: TaskId) =>
  (loopOf(graph, taskId)?.rounds ?? [])
    .flatMap(({ reading }) =>
      reading != null && LoopReading.guards.Count(reading) ? [reading] : []
    )
    .at(-1)?.leadDismissed ?? [];

/** The count with every Lead dismissal of the Loop beside it (ADR 0146). */
const withDismissals = (
  reading: CountReading,
  book: VulnerabilityBook,
  graph: Constellation,
  taskId: TaskId
): CountReading => ({
  ...reading,
  leadDismissed: leadDismissals(listed(book), graph.id, earlierDismissals(graph, taskId)),
});

const source = (model: ReadModel, requested: Constellation, taskId: TaskId) => {
  const graph = model.constellations.get(requested.id)?.graph ?? requested;
  const all = model.vulnerabilities?.get(graph.workspaceId) ?? emptyBook;
  const worktree = leadWorktree(model, graph);
  const related = countsInLoop(model, graph, taskId);
  const scope = leadScope(model, graph, worktree);

  return { graph, worktree, scope, book: loopBook(all, scope, related) };
};

const leadScope = (
  model: ReadModel,
  graph: Constellation,
  worktree: ReturnType<typeof leadWorktree>
) =>
  checkoutOf(
    model,
    graph.workspaceId,
    worktree,
    graph.leadCheckout ?? model.sessions.get(graph.leadSessionId)?.session.cwd
  );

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
      count: (requested, of, taskId) =>
        Effect.gen(function* () {
          const before = yield* store.model;
          const { book, graph, worktree, scope } = source(before, requested, taskId);
          const { records, basis } = yield* loopAttribution(before, book, graph, taskId, worktree);
          const after = yield* store.model;

          // A Sweep may have recorded while Git was running. Use the latest book, without exemptions.
          if (
            before.vulnerabilities?.get(graph.workspaceId) !==
              after.vulnerabilities?.get(graph.workspaceId) ||
            before.constellations.get(graph.id) !== after.constellations.get(graph.id) ||
            before.worktreeGenerations !== after.worktreeGenerations ||
            before.worktrees !== after.worktrees ||
            before.workspaces !== after.workspaces ||
            !sameCheckout(scope, leadScope(after, graph, worktree))
          ) {
            const latest = source(after, requested, taskId);

            return withDismissals(
              countOpen(
                listed(latest.book).map(({ id, severity, status }) => ({ id, severity, status })),
                of,
                latest.graph === graph ? basis : loopCountBasis(loopBaseline(latest.graph, taskId))
              ),
              latest.book,
              latest.graph,
              taskId
            );
          }

          return withDismissals(countOpen(records, of, basis), book, graph, taskId);
        }),
      timeoutMs: LOOP_CHECK_TIMEOUT_MS,
    };
  })
);

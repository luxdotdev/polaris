import {
  DomainEvent,
  type Constellation,
  type EventEnvelope,
  type HostId,
} from "@polaris/protocol";
import { worktreeIdFor } from "../../engine/decider.ts";
import { Effect, Option, Predicate } from "effect";
import { samePath } from "../../git/WorktreeTracker.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { CleanupCandidate } from "../cleanup/inspect.ts";
import { occupancyOf } from "../cleanup/occupancy.ts";
import { CleanupReports } from "../cleanup/reports.ts";
import { finalTask } from "../final.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { leadRef, ownLeadPath } from "../leadCheckout.ts";
import { accepted } from "../projections.ts";
import { placedFor } from "./ownPlacement.ts";
import { TransferStorage } from "./storage.ts";

/** Archived, a Gate accepted, or the final Task accepted (ENG-1250): worktrees may then go. */
export const cleanupEligible = (graph: Constellation) => {
  const final = finalTask(graph.tasks);

  return (
    graph.state === "archived" ||
    (final !== undefined && accepted(graph, final.id)) ||
    graph.tasks.some(
      (task) =>
        task.kind === "gate" &&
        graph.attempts.findLast((a) => a.taskId === task.id)?.state === "accepted"
    )
  );
};

const recordRemoval = (store: EventStore["Service"], candidate: CleanupCandidate) =>
  store
    .commit({
      commandId: null,
      decide: (model) => {
        const { attempt, prepared } = candidate;

        const workspaceId =
          model.sessions.get(attempt.sessionId)?.session.workspaceId ??
          [...model.workspaces.values()].find((workspace) =>
            samePath(workspace.path, prepared.repoPath)
          )?.id;

        if (workspaceId === undefined) return Effect.succeed([]);
        const id = worktreeIdFor(prepared.worktree);

        const detected = [...model.worktrees.values()].find(
          (tree) => tree.workspaceId === workspaceId && samePath(tree.path, prepared.worktree)
        );

        const ids = new Set([id, worktreeIdFor(attempt.worktree), detected?.id ?? id]);

        return Effect.succeed(
          [...ids].map((worktreeId) =>
            DomainEvent.cases.WorktreeRemoved.make({ workspaceId, worktreeId })
          )
        );
      },
    })
    .pipe(
      Effect.asVoid,
      Effect.catchTag("ServiceError", (error) =>
        Effect.logWarning(`Could not record Worktree removal: ${error.message}`)
      )
    );

/**
 * Run after working scopes close; remote callers supply the fetched owner head reference.
 * `sequence` names the commit that triggered it, for its report (null on a worker Host).
 */
export const cleanupConstellationWorktrees = Effect.fnUntraced(function* (
  graph: Constellation,
  leadPath: string,
  hostId: HostId,
  mergedRef: string = leadRef(graph),
  sequence: number | null = null
) {
  if (!cleanupEligible(graph)) return [];
  const storage = yield* TransferStorage;
  const worktrees = yield* ConstellationWorktrees;
  const store = yield* EventStore;
  const candidates: Array<CleanupCandidate> = [];

  for (const placement of yield* storage.placements) {
    if (placement.removed) continue;

    const attempt = graph.attempts.findLast((a) => placedFor(placement, graph.id, a));

    if (
      attempt !== undefined &&
      !candidates.some((c) => samePath(c.prepared.worktree, placement.prepared.worktree))
    )
      candidates.push({ attempt, prepared: placement.prepared });
  }

  // Read afresh for each check: occupancy spans every Constellation and session on this Host.
  const occupancy = Effect.map(store.model, (model) =>
    occupancyOf(model, hostId, model.constellations.get(graph.id)?.graph ?? graph)
  );

  const results = yield* worktrees.cleanup(
    graph,
    leadPath,
    candidates,
    occupancy,
    mergedRef,
    (candidate) => recordRemoval(store, candidate)
  );

  const reports = yield* Effect.serviceOption(CleanupReports);

  if (Option.isSome(reports)) yield* reports.value.record(graph.id, sequence, results);

  for (const result of results)
    if (!result.removed && result.reason?.startsWith("The removal failed") === true)
      yield* Effect.logWarning(`Worktree cleanup: ${result.worktree}: ${result.reason}`);

  return results;
});

export const cleanupCommittedWorktrees = Effect.fnUntraced(function* (
  envelopes: ReadonlyArray<EventEnvelope>,
  hostId: HostId
) {
  const ids = new Set(
    envelopes.flatMap(({ event: e }) =>
      Predicate.isTagged(e, "AttemptAccepted") || Predicate.isTagged(e, "ConstellationStateChanged")
        ? [e.constellationId]
        : []
    )
  );

  const sequence = envelopes.reduce((last, e) => Math.max(last, e.sequence), 0);
  const store = yield* EventStore;
  const model = yield* store.model;

  for (const id of ids) {
    const graph = model.constellations.get(id)?.graph;

    const path =
      graph === undefined
        ? undefined
        : yield* Effect.promise(() =>
            ownLeadPath(graph, model.sessions.get(graph.leadSessionId)?.session.cwd)
          );

    if (graph !== undefined && path !== undefined)
      yield* cleanupConstellationWorktrees(graph, path, hostId, leadRef(graph), sequence);
  }
});

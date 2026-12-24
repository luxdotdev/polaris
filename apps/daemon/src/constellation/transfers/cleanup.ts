import {
  DomainEvent,
  type Constellation,
  type EventEnvelope,
  type HostId,
} from "@polaris/protocol";
import { worktreeIdFor } from "../../engine/decider.ts";
import { Effect, Option, Predicate } from "effect";
import { canonicalPath, samePath } from "../../git/WorktreeTracker.ts";
import { EventStore } from "../../store/EventStore.ts";
import { CleanupLimits, gitWithin } from "../cleanup/deadline.ts";
import type { CleanupCandidate } from "../cleanup/inspect.ts";
import {
  mirrorsIn,
  occupancyOf,
  type OccupancySource,
  pathResolver,
} from "../cleanup/occupancy.ts";
import { CleanupReports } from "../cleanup/reports.ts";
import { finalTask } from "../final.ts";
import { ConstellationWorktrees, transferError } from "../worktrees.ts";
import { leadRef, ownLeadPath } from "../leadCheckout.ts";
import { accepted } from "../projections.ts";
import { placedFor, placementOwner } from "./ownPlacement.ts";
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

  const seen = new Set<string>();

  for (const placement of yield* storage.placements) {
    if (placement.removed) continue;

    const owner = placementOwner(placement);

    if (owner.constellationId !== graph.id) continue;

    const attempt = graph.attempts.findLast((a) => placedFor(placement, graph.id, a, owner));
    const path = canonicalPath(placement.prepared.worktree);

    if (attempt === undefined || seen.has(path)) continue;
    seen.add(path);
    candidates.push({ attempt, prepared: placement.prepared });
  }

  // Read afresh for each check: occupancy spans every Constellation and session on this Host.
  const real = pathResolver();

  const occupancy: OccupancySource = {
    read: Effect.gen(function* () {
      const model = yield* store.model;

      return occupancyOf(model, hostId, graph, yield* mirrorsIn(model, storage), real);
    }),
    whileRemoving: (worktree, removal) =>
      store
        .whileRemoving(worktree, removal)
        .pipe(
          Effect.mapError((error) =>
            Predicate.isTagged(error, "ServiceError")
              ? transferError("E-STORE", error.message, true)
              : error
          )
        ),
  };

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
    if (result.reason?.includes("The removal failed") === true)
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

    if (graph === undefined || !cleanupEligible(graph)) continue;

    const path = yield* gitWithin((yield* CleanupLimits).checkMs, () =>
      ownLeadPath(graph, model.sessions.get(graph.leadSessionId)?.session.cwd)
    ).pipe(
      Effect.tapError((e) => Effect.logWarning(`Worktree cleanup of ${id} skipped: ${e.message}`)),
      Effect.orElseSucceed(() => undefined)
    );

    if (path !== undefined)
      yield* cleanupConstellationWorktrees(graph, path, hostId, leadRef(graph), sequence);
  }
});

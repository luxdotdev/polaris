import {
  DomainEvent,
  type Constellation,
  type ConstellationTransferError,
  type EventEnvelope,
  type HostId,
} from "@polaris/protocol";
import { worktreeIdFor } from "../../engine/decider.ts";
import { Cause, Effect, Fiber, Layer, Option, Predicate } from "effect";
import { constellationRef } from "../../git/constellationBundles.ts";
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
import { CleanupReports, type CleanupResult } from "../cleanup/reports.ts";
import { resumeRemovals } from "../cleanup/resume.ts";
import { kept, unsettled } from "../cleanup/run.ts";
import { ConstellationOwner } from "../runtime.ts";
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

/** This Host's placements for `graph`'s Attempts that no cleanup has removed. */
const candidatesOf = Effect.fnUntraced(function* (
  graph: Constellation,
  storage: TransferStorage["Service"]
) {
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

  return candidates;
});

/** `EventStore.whileRemoving` with a cleanup's own error. */
const fenced =
  (store: EventStore["Service"]): OccupancySource["whileRemoving"] =>
  (worktree, removal) =>
    store
      .whileRemoving(worktree, removal)
      .pipe(
        Effect.mapError((error) =>
          Predicate.isTagged(error, "ServiceError")
            ? transferError("E-STORE", error.message, true)
            : error
        )
      );

/**
 * Run after working scopes close; remote callers supply the fetched owner head reference.
 * `sequence` names the commit that triggered it, for its report (null on a worker Host). It
 * reports every candidate before its first git, then each as it settles (V-5).
 */
export const cleanupConstellationWorktrees = Effect.fnUntraced(function* (
  graph: Constellation,
  leadPath: string | Effect.Effect<string, ConstellationTransferError>,
  hostId: HostId,
  mergedRef: string = leadRef(graph),
  sequence: number | null = null
) {
  if (!cleanupEligible(graph)) return [];
  const storage = yield* TransferStorage;
  const worktrees = yield* ConstellationWorktrees;
  const store = yield* EventStore;
  const reports = yield* Effect.serviceOption(CleanupReports);
  const candidates = yield* candidatesOf(graph, storage);

  if (candidates.length === 0) return [];
  let latest: ReadonlyArray<CleanupResult> = [];

  const report = (results: ReadonlyArray<CleanupResult>) =>
    Effect.suspend(() => {
      latest = results;

      return Option.isSome(reports)
        ? reports.value.record(graph.id, sequence, results)
        : Effect.void;
    });

  // The model is read afresh for each check: occupancy spans every Constellation and session here.
  const paths = pathResolver();

  const occupancyNow = Effect.gen(function* () {
    const model = yield* store.model;

    return occupancyOf(model, hostId, graph, yield* mirrorsIn(model, storage), paths.real);
  });

  const occupancy: OccupancySource = {
    read: occupancyNow,
    readLast: Effect.andThen(Effect.sync(paths.lookAgain), occupancyNow),
    whileRemoving: fenced(store),
  };

  yield* report(candidates.map(unsettled));

  const results = yield* Effect.gen(function* () {
    const path = Effect.isEffect(leadPath) ? yield* leadPath : leadPath;

    return yield* worktrees.cleanup(
      graph,
      path,
      candidates,
      occupancy,
      mergedRef,
      (candidate) => recordRemoval(store, candidate),
      report
    );
  }).pipe(
    // Whatever ends a cleanup early, nothing stays reported as still being cleaned.
    Effect.tapCause((cause) =>
      report(
        latest.map((result, i) =>
          result.open === "cleaning"
            ? kept(candidates[i]!, `The cleanup stopped: ${Cause.pretty(cause).split("\n")[0]}`)
            : result
        )
      )
    )
  );

  yield* report(results);

  for (const result of results)
    if (result.reason?.includes("The removal failed") === true)
      yield* Effect.logWarning(`Worktree cleanup: ${result.worktree}: ${result.reason}`);

  return results;
});

/** This Host's own graph `id`, cleaned from its Lead's checkout. */
const cleanupOwn = Effect.fnUntraced(function* (
  graph: Constellation,
  hostId: HostId,
  sequence: number | null
) {
  const model = yield* (yield* EventStore).model;
  const { checkMs } = yield* CleanupLimits;

  const leadPath = gitWithin(checkMs, () =>
    ownLeadPath(graph, model.sessions.get(graph.leadSessionId)?.session.cwd)
  ).pipe(
    Effect.flatMap((path) =>
      path === undefined
        ? Effect.fail(transferError("E-LEAD", "The Lead checkout is unavailable"))
        : Effect.succeed(path)
    )
  );

  yield* cleanupConstellationWorktrees(graph, leadPath, hostId, leadRef(graph), sequence).pipe(
    Effect.catchTag("ConstellationTransferError", (e) =>
      Effect.logWarning(`Worktree cleanup of ${graph.id} skipped: ${e.message}`)
    )
  );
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
  const model = yield* (yield* EventStore).model;

  for (const id of ids) {
    const graph = model.constellations.get(id)?.graph;

    if (graph !== undefined && cleanupEligible(graph)) yield* cleanupOwn(graph, hostId, sequence);
  }
});

/** The Constellations whose cleanup an earlier Daemon started and never settled. */
const unfinished = Effect.fnUntraced(function* (storage: TransferStorage["Service"]) {
  return new Set(
    (yield* storage.placements).flatMap((placement) =>
      placement.cleaning === undefined || placement.removed
        ? []
        : [placementOwner(placement).constellationId]
    )
  );
});

/**
 * As the Daemon starts: fences each worktree a git of the last one may still be deleting, then
 * runs the cleanups it left unsettled (V-5). The fences are up before this Layer is built.
 */
export const resumeCleanups = Layer.effectDiscard(
  Effect.gen(function* () {
    const storage = yield* TransferStorage;
    const worktrees = yield* ConstellationWorktrees;
    const store = yield* EventStore;
    const hostId = yield* ConstellationOwner;
    const scope = yield* Effect.scope;
    const ids = yield* unfinished(storage);

    if (ids.size === 0) return;

    const removals = yield* resumeRemovals(
      storage,
      (worktree, removal) => worktrees.hold(worktree, fenced(store)(worktree, removal)),
      scope
    );

    const again = Effect.gen(function* () {
      yield* Fiber.awaitAll(removals);
      const model = yield* store.model;

      for (const id of ids) {
        const graph = model.constellations.get(id)?.graph;

        if (graph !== undefined) {
          yield* cleanupOwn(graph, hostId, null);
          continue;
        }

        const mirror = (yield* storage.assignments)
          .filter((a) => a.graph.id === id)
          .toSorted((a, b) => b.graph.revision - a.graph.revision)[0];

        if (mirror !== undefined)
          yield* cleanupConstellationWorktrees(
            mirror.graph,
            mirror.repoPath,
            hostId,
            constellationRef(id, null)
          );
      }
    });

    yield* again.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Worktree cleanup failed", cause)),
      Effect.forkIn(scope)
    );
  })
);

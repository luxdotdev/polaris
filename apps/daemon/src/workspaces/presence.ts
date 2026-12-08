/**
 * Whether each registered Workspace's directory is still there (ENG-1152, ENG-1301).
 * Background work skips missing Workspaces; Clients see changes as `WorkspaceUpdated`.
 */
import { DomainEvent, Workspace, type WorkspaceId } from "@polaris/protocol";
import { stat } from "node:fs/promises";
import { Effect } from "effect";
import { isWithin } from "../files/fs.ts";
import type { EventStore } from "../store/EventStore.ts";

/** Missing when the directory is absent or a path component is not a directory, not on permission errors. */
export const isDirectoryMissing = (path: string): Effect.Effect<boolean> =>
  Effect.promise(() =>
    stat(path).then(
      (stats) => !stats.isDirectory(),
      (error: NodeJS.ErrnoException) => error.code === "ENOENT" || error.code === "ENOTDIR"
    )
  );

/**
 * Looks at each Workspace's directory and records the ones whose `missing` changed.
 * Returns the ids missing now; a failed commit leaves the marks as they were.
 */
export const refreshWorkspacePresence = (
  store: EventStore["Service"],
  workspaces: Iterable<Workspace>
): Effect.Effect<ReadonlySet<WorkspaceId>> =>
  Effect.gen(function* () {
    const observed = yield* Effect.forEach(
      workspaces,
      (workspace) =>
        Effect.map(isDirectoryMissing(workspace.path), (missing) => ({
          id: workspace.id,
          missing,
        })),
      { concurrency: 8 }
    );

    yield* store
      .commit({
        commandId: null,
        decide: (model) =>
          Effect.succeed(
            observed.flatMap(({ id, missing }) => {
              const current = model.workspaces.get(id);

              if (current === undefined || current.missing === missing) return [];

              return [
                DomainEvent.cases.WorkspaceUpdated.make({
                  workspace: new Workspace({
                    id: current.id,
                    path: current.path,
                    name: current.name,
                    isGitRepo: current.isGitRepo,
                    worktreeRoot: current.worktreeRoot,
                    hidden: current.hidden,
                    worktreeSetup: current.worktreeSetup,
                    sessionGrant: current.sessionGrant,
                    registeredAt: current.registeredAt,
                    missing,
                  }),
                }),
              ];
            })
          ),
      })
      .pipe(Effect.catchCause((cause) => Effect.logWarning("recording missing Workspaces", cause)));

    return new Set(observed.flatMap(({ id, missing }) => (missing ? [id] : [])));
  });

/** A failed files watch can observe a missing Workspace before the next sweep. */
export const noteWorkspaceWatchFailure = (store: EventStore["Service"], path: string) =>
  Effect.gen(function* () {
    const model = yield* store.model;

    const containing = [...model.workspaces.values()].filter(
      (workspace) => !workspace.missing && isWithin(workspace.path, path)
    );

    if (containing.length > 0) yield* refreshWorkspacePresence(store, containing);
  });

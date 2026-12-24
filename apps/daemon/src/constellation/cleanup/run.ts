import { existsSync } from "node:fs";
import {
  type Constellation,
  type ConstellationTransferError,
  WorktreeRequest,
} from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import { listWorktrees, removeRegisteredWorktree, samePath } from "../../git/WorktreeTracker.ts";
import type { PathLocks } from "../pathLocks.ts";
import { encodePlacement, type TransferStorage } from "../transfers/storage.ts";
import { CleanupLimits, type CleanupTimes, GIT_TIMEOUT, gitWithin } from "./deadline.ts";
import { type CleanupCandidate, inspectCandidate, recheck } from "./inspect.ts";
import type { OccupancySource } from "./occupancy.ts";
import type { CleanupResult } from "./reports.ts";

export interface CleanupInput {
  readonly graph: Constellation;
  readonly leadPath: string;
  readonly candidates: ReadonlyArray<CleanupCandidate>;
  readonly occupancy: OccupancySource;
  readonly mergedRef: string;
  readonly onRemoved?: ((candidate: CleanupCandidate) => Effect.Effect<void>) | undefined;
}

/** One run's git: each call within its limit, and the timeouts so far. */
interface CleanupGit {
  readonly limits: CleanupTimes;
  readonly within: <A>(
    ms: number,
    run: () => Promise<A>
  ) => Effect.Effect<A, ConstellationTransferError>;
  readonly timeouts: () => number;
}

const cleanupGit = (limits: CleanupTimes): CleanupGit => {
  let timeouts = 0;

  return {
    limits,
    timeouts: () => timeouts,
    within: (ms, run) =>
      gitWithin(ms, run).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (error.code === GIT_TIMEOUT) timeouts++;
          })
        )
      ),
  };
};

const kept = (candidate: CleanupCandidate, reason: string): CleanupResult => ({
  taskId: candidate.attempt.taskId,
  worktree: candidate.prepared.worktree,
  removed: false,
  reason,
});

/**
 * What a failed removal left (ENG-1267): git drops its registration before it deletes files, so the
 * worktree may be gone from git with files left on disk. Still registered, or moved, it is kept.
 */
const afterFailedRemoval = async (
  candidate: CleanupCandidate,
  path: string,
  failure: string
): Promise<CleanupResult> => {
  const { repoPath, branch } = candidate.prepared;

  if ((await listWorktrees(repoPath)).some((w) => w.path === path || w.branch === branch))
    return kept(candidate, failure);

  return {
    ...kept(candidate, failure),
    removed: true,
    reason: existsSync(path)
      ? `Git no longer lists it, but files are left there; delete the directory. ${failure}`
      : null,
  };
};

const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(WorktreeRequest));

/** Ends every placement at `worktree`; one this misses is ended by the next cleanup. */
const markRemoved = (storage: TransferStorage["Service"], worktree: string) =>
  Effect.gen(function* () {
    for (const placement of yield* storage.placements)
      if (!placement.removed && samePath(placement.prepared.worktree, worktree))
        yield* storage.put(
          "placements",
          decodeRequest(placement.request).key,
          encodePlacement({ ...placement, removed: true })
        );
  }).pipe(
    Effect.catchTag("ConstellationTransferError", (error) =>
      Effect.logWarning(`Could not record that ${worktree} was removed: ${error.message}`)
    )
  );

/** One candidate: inspect, re-read who is in it, re-check git, then remove (ENG-1250). */
const cleanOne = Effect.fnUntraced(function* (
  { graph, leadPath, occupancy, mergedRef, onRemoved }: CleanupInput,
  candidate: CleanupCandidate,
  storage: TransferStorage["Service"],
  git: CleanupGit
) {
  const { checkMs, removeMs } = git.limits;
  const before = yield* occupancy.read;
  const input = { ...candidate, graph, leadPath, mergedRef, hostId: before.hostId };
  const busy = before.occupied(candidate.prepared.worktree);

  if (busy !== null) return kept(candidate, busy);

  const first = yield* git.within(checkMs, () => inspectCandidate(input));

  if (first.kept !== null) {
    if (first.gone === true) yield* markRemoved(storage, candidate.prepared.worktree);

    return kept(candidate, first.kept);
  }

  // A Turn or an Attempt may have started while git ran: read the model again.
  const now = (yield* occupancy.read).occupied(candidate.prepared.worktree);

  if (now !== null) return kept(candidate, now);

  const again = yield* git.within(checkMs, () => recheck(input, first));

  if (again.kept !== null) return kept(candidate, again.kept);

  const removal = git
    .within(removeMs, () =>
      removeRegisteredWorktree({
        repoPath: candidate.prepared.repoPath,
        path: first.entry.path,
        branch: candidate.prepared.branch,
        head: first.head,
        aliases: [candidate.prepared.worktree, candidate.attempt.worktree],
      })
    )
    .pipe(
      Effect.as<CleanupResult>({ ...kept(candidate, ""), removed: true, reason: null }),
      Effect.catchTag("ConstellationTransferError", (error) => {
        const failure = `The removal failed: ${error.message}`;

        return git
          .within(checkMs, () => afterFailedRemoval(candidate, first.entry.path, failure))
          .pipe(Effect.orElseSucceed(() => kept(candidate, failure)));
      }),
      Effect.map((result): CleanupResult =>
        result.removed && again.ignored.total > 0 ? { ...result, ignored: again.ignored } : result
      ),
      Effect.tap((result) =>
        result.removed
          ? markRemoved(storage, result.worktree).pipe(
              Effect.andThen(onRemoved?.(candidate) ?? Effect.void)
            )
          : Effect.void
      ),
      Effect.uninterruptible
    );

  // V-6: nothing starts in the worktree from this last read until git is done with it.
  return yield* occupancy.whileRemoving(
    candidate.prepared.worktree,
    Effect.flatMap(occupancy.read, (last) => {
      const user = last.occupied(candidate.prepared.worktree);

      return user === null ? removal : Effect.succeed(kept(candidate, user));
    })
  );
});

/** Cleans each candidate alone in its worktree; a Dispatch elsewhere and a merge never wait for it. */
export const runCleanup = Effect.fnUntraced(function* (
  input: CleanupInput,
  storage: TransferStorage["Service"],
  locks: PathLocks
) {
  const git = cleanupGit(yield* CleanupLimits);
  const results: Array<CleanupResult> = [];

  for (const candidate of input.candidates) {
    if (git.timeouts() >= git.limits.timeouts) {
      results.push(kept(candidate, "Not checked: git did not finish for other worktrees"));
      continue;
    }

    const result = yield* locks
      .tryHold(candidate.prepared.worktree, cleanOne(input, candidate, storage, git))
      .pipe(
        Effect.catchTag("ConstellationTransferError", (error) =>
          Effect.succeedSome(kept(candidate, `The cleanup check failed: ${error.message}`))
        )
      );

    results.push(
      Option.getOrElse(result, () => kept(candidate, "A Dispatch or another cleanup is using it"))
    );
  }

  return results;
});

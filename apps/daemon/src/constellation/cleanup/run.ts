import { type Constellation, type ConstellationTransferError } from "@polaris/protocol";
import { Effect, Option } from "effect";
import {
  listWorktrees,
  pathCanonicalizer,
  removeRegisteredWorktree,
} from "../../git/WorktreeTracker.ts";
import type { PathLocks } from "../pathLocks.ts";
import type { TransferStorage } from "../transfers/storage.ts";
import { CleanupLimits, type CleanupTimes, GIT_TIMEOUT, gitWithin } from "./deadline.ts";
import { type DeviceOf, worktreeDevices } from "./devices.ts";
import { type CleanupCandidate, inspectCandidate, recheck } from "./inspect.ts";
import { type PlacementMarks, placementMarks } from "./marks.ts";
import type { OccupancySource } from "./occupancy.ts";
import { presenceAt } from "./presence.ts";
import { removeFenced } from "./removal.ts";
import type { CleanupResult } from "./reports.ts";

export interface CleanupInput {
  readonly graph: Constellation;
  readonly leadPath: string;
  readonly candidates: ReadonlyArray<CleanupCandidate>;
  readonly occupancy: OccupancySource;
  readonly mergedRef: string;
  readonly onRemoved?: ((candidate: CleanupCandidate) => Effect.Effect<void>) | undefined;
  /** Every candidate's result so far, those not reached yet still open. */
  readonly onProgress?:
    | ((results: ReadonlyArray<CleanupResult>) => Effect.Effect<void>)
    | undefined;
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

/** What one run keeps from candidate to candidate. */
interface CleanupRun {
  readonly marks: PlacementMarks;
  readonly registryPath: (path: string) => string;
  readonly deviceOf: DeviceOf;
  readonly git: CleanupGit;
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

export const kept = (candidate: CleanupCandidate, reason: string): CleanupResult => ({
  taskId: candidate.attempt.taskId,
  worktree: candidate.prepared.worktree,
  removed: false,
  reason,
});

/** A candidate its cleanup has yet to settle. */
export const unsettled = (candidate: CleanupCandidate): CleanupResult => ({
  taskId: candidate.attempt.taskId,
  worktree: candidate.prepared.worktree,
  removed: false,
  reason: null,
  open: "cleaning",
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
    reason:
      presenceAt(path) === "absent"
        ? null
        : `Git no longer lists it, but files are left there; delete the directory. ${failure}`,
  };
};

/** One candidate: inspect, re-read who is in it, re-check git, then remove (ENG-1250). */
const cleanOne = Effect.fnUntraced(function* (
  { graph, leadPath, occupancy, mergedRef, onRemoved }: CleanupInput,
  candidate: CleanupCandidate,
  { marks, registryPath, deviceOf, git }: CleanupRun
) {
  const { checkMs, removeMs } = git.limits;
  const before = yield* occupancy.read;

  const input = {
    ...candidate,
    graph,
    leadPath,
    mergedRef,
    registryPath,
    deviceOf,
    hostId: before.hostId,
  };

  const busy = before.occupied(candidate.prepared.worktree);

  if (busy !== null) return kept(candidate, busy);

  const first = yield* git.within(checkMs, () => inspectCandidate(input));

  if (first.kept !== null) {
    if (first.gone === true) yield* marks.tryMark([candidate.prepared.worktree], "removed");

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
      )
    );

  return yield* removeFenced({
    marks,
    occupancy,
    worktree: candidate.prepared.worktree,
    removal,
    onRemoved: onRemoved?.(candidate) ?? Effect.void,
    kept: (reason) => kept(candidate, reason),
  });
});

/** Cleans each candidate alone in its worktree; a Dispatch elsewhere and a merge never wait for it. */
export const runCleanup = Effect.fnUntraced(function* (
  input: CleanupInput,
  storage: TransferStorage["Service"],
  locks: PathLocks
) {
  const git = cleanupGit(yield* CleanupLimits);
  const marks = placementMarks(storage);

  const run: CleanupRun = {
    marks,
    registryPath: pathCanonicalizer(),
    deviceOf: worktreeDevices(),
    git,
  };

  const results: Array<CleanupResult> = [];

  const progress = () =>
    input.onProgress?.([...results, ...input.candidates.slice(results.length).map(unsettled)]) ??
    Effect.void;

  const settle = Effect.fnUntraced(function* (result: CleanupResult) {
    results.push(result);
    yield* progress();
  });

  yield* marks.tryMark(
    input.candidates.map((c) => c.prepared.worktree),
    "pending"
  );
  yield* progress();

  for (const candidate of input.candidates) {
    if (git.timeouts() >= git.limits.timeouts) {
      yield* settle(kept(candidate, "Not checked: git did not finish for other worktrees"));
      continue;
    }

    const cleaned = cleanOne(input, candidate, run).pipe(
      Effect.catchTag("ConstellationTransferError", (error) =>
        Effect.succeed(kept(candidate, `The cleanup check failed: ${error.message}`))
      ),
      // Unmarked under the lock: another cleanup's `removing` mark is never cleared here.
      Effect.tap((result) =>
        result.removed ? Effect.void : marks.tryMark([candidate.prepared.worktree], null)
      )
    );

    const result = yield* locks.tryHold(candidate.prepared.worktree, cleaned);

    yield* settle(
      Option.getOrElse(result, (): CleanupResult => ({
        ...kept(candidate, "A Dispatch or another cleanup is using it"),
        open: "held",
      }))
    );
  }

  return results;
});

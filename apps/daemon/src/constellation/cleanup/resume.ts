/**
 * What a restart owes the cleanups it cut off (V-5): a git that outlived the last Daemon may still
 * be deleting a worktree, so the worktree is fenced again until that git is gone.
 */
import { Context, Effect, type Scope } from "effect";
import { EXIT_WAIT_MS, KILL_GRACE_MS } from "../../git/interrupt.ts";
import { canonicalPath, pathCanonicalizer } from "../../git/WorktreeTracker.ts";
import { childEnv } from "../../service/childEnv.ts";
import { executableOf } from "../../platform/executable.ts";
import { killTree } from "../../platform/processes.ts";
import type { TransferStorage } from "../transfers/storage.ts";
import { CleanupLimits } from "./deadline.ts";
import { placementMarks } from "./marks.ts";
import type { OccupancySource } from "./occupancy.ts";
import { presenceAt } from "./presence.ts";

const POLL_MS = 250;

/** The `git worktree remove` processes for `worktree` in the lines of `ps -o pid=,command=`. */
export const removalsIn = (listing: string, worktree: string): ReadonlyArray<number> => {
  const ends = [worktree, canonicalPath(worktree)].map((path) => ` worktree remove ${path}`);

  return listing.split("\n").flatMap((line) => {
    const pid = Number.parseInt(line, 10);

    return pid > 0 && ends.some((end) => line.trimEnd().endsWith(end)) ? [pid] : [];
  });
};

/** The gits removing `worktree` now; null when this system can't list its processes. */
const running = (worktree: string) =>
  Effect.promise(async () => {
    if (process.platform === "win32") return null;

    try {
      const ps = Bun.spawn([executableOf("ps"), "-A", "-ww", "-o", "pid=,command="], {
        env: childEnv(),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        timeout: 10_000,
      });

      const listing = await new Response(ps.stdout).text();

      return (await ps.exited) === 0 ? removalsIn(listing, worktree) : null;
    } catch {
      return null;
    }
  });

/** Nothing is left to delete, or no git is at it; unknown counts as a git still running. */
const isGone = (worktree: string) =>
  Effect.map(running(worktree), (pids) =>
    pids === null ? presenceAt(worktree) === "absent" : pids.length === 0
  );

const goneWithin = Effect.fnUntraced(function* (worktree: string, ms: number) {
  let waited = 0;

  while (!(yield* isGone(worktree))) {
    if (waited >= ms) return false;
    yield* Effect.sleep(POLL_MS);
    waited += POLL_MS;
  }

  return true;
});

const signal = (worktree: string, name: NodeJS.Signals) =>
  Effect.flatMap(running(worktree), (pids) =>
    Effect.promise(() => Promise.all((pids ?? []).map((pid) => killTree(pid, name))))
  );

/** Waits for the git an earlier Daemon left removing `worktree`; past its limit, ends it. */
const leftoverGitGone = Effect.fnUntraced(function* (worktree: string) {
  if (yield* goneWithin(worktree, (yield* CleanupLimits).removeMs)) return;
  yield* signal(worktree, "SIGTERM");

  if (yield* goneWithin(worktree, KILL_GRACE_MS)) return;
  yield* signal(worktree, "SIGKILL");
  yield* goneWithin(worktree, EXIT_WAIT_MS);
});

/** How a restart learns that no git of the Daemon before it still removes a worktree. */
export class LeftoverGit extends Context.Reference<(worktree: string) => Effect.Effect<void>>(
  "polaris/constellation/LeftoverGit",
  { defaultValue: () => leftoverGitGone }
) {}

/**
 * Holds every worktree an earlier Daemon was removing until its git is gone, then leaves it to the
 * next cleanup. Every fence is up when this returns, with the fibers that lift them.
 */
export const resumeRemovals = Effect.fnUntraced(function* (
  storage: Pick<TransferStorage["Service"], "get" | "placements" | "placementsAfter" | "put">,
  hold: OccupancySource["whileRemoving"],
  scope: Scope.Scope
) {
  const gone = yield* LeftoverGit;
  const marks = placementMarks(storage);
  const canonical = pathCanonicalizer();
  const worktrees = new Map<string, string>();

  for (const { cleaning, removed, prepared } of yield* storage.placements) {
    if (cleaning !== "removing" || removed) continue;
    const path = canonical(prepared.worktree);

    if (!worktrees.has(path)) worktrees.set(path, prepared.worktree);
  }

  return yield* Effect.forEach([...worktrees.values()], (worktree) =>
    hold(
      worktree,
      gone(worktree).pipe(
        // Cleared first: `pending` never replaces `removing`, which another cleanup may hold.
        Effect.andThen(marks.tryMark([worktree], null)),
        Effect.andThen(marks.tryMark([worktree], "pending"))
      )
    ).pipe(Effect.forkIn(scope, { startImmediately: true }))
  );
});

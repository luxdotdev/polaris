import { type ConstellationTransferError } from "@polaris/protocol";
import { Effect } from "effect";
import type { TransferStorage } from "../transfers/storage.ts";
import { markPlacements, tryMarkPlacements } from "./marks.ts";
import type { OccupancySource } from "./occupancy.ts";
import type { CleanupResult } from "./reports.ts";

/**
 * V-6, V-5: from the last read of who is in `worktree` until `removal`'s git is done, nothing
 * starts there. The mark is on disk before git runs, so a restart puts the fence up again.
 */
export const removeFenced = (input: {
  readonly storage: Pick<TransferStorage["Service"], "placements" | "put">;
  readonly occupancy: OccupancySource;
  readonly worktree: string;
  readonly removal: Effect.Effect<CleanupResult>;
  readonly onRemoved: Effect.Effect<void>;
  /** The result when `user` turned out to be in it. */
  readonly occupied: (user: string) => CleanupResult;
}): Effect.Effect<CleanupResult, ConstellationTransferError> => {
  const { storage, occupancy, worktree, removal, onRemoved, occupied } = input;

  const finished = removal.pipe(
    Effect.tap((result) =>
      result.removed
        ? Effect.andThen(tryMarkPlacements(storage, [worktree], "removed"), onRemoved)
        : Effect.void
    ),
    Effect.uninterruptible
  );

  return occupancy.whileRemoving(
    worktree,
    Effect.flatMap(occupancy.readLast, (last) => {
      const user = last.occupied(worktree);

      return user === null
        ? Effect.andThen(markPlacements(storage, [worktree], "removing"), finished)
        : Effect.succeed(occupied(user));
    })
  );
};

import { WorktreeRequest } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { samePath } from "../../git/WorktreeTracker.ts";
import { type CleaningMark, encodePlacement, type TransferStorage } from "../transfers/storage.ts";

type Storage = Pick<TransferStorage["Service"], "placements" | "put">;

const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(WorktreeRequest));

/**
 * Records how far a cleanup got with `worktrees`, for a Daemon that restarts before it ends
 * (`resume.ts`): waiting for its look, being removed, neither (null), or removed for good.
 */
export const markPlacements = Effect.fnUntraced(function* (
  storage: Storage,
  worktrees: ReadonlyArray<string>,
  mark: CleaningMark | "removed" | null
) {
  for (const { cleaning, ...placement } of yield* storage.placements) {
    if (placement.removed || !worktrees.some((w) => samePath(placement.prepared.worktree, w)))
      continue;

    // Another cleanup that is already removing it says more than this one's wait.
    if (cleaning === (mark ?? undefined) || (mark === "pending" && cleaning === "removing"))
      continue;

    yield* storage.put(
      "placements",
      decodeRequest(placement.request).key,
      encodePlacement(
        mark === "removed"
          ? { ...placement, removed: true }
          : { ...placement, ...(mark !== null && { cleaning: mark }) }
      )
    );
  }
});

/** `markPlacements` where a failure only costs the next cleanup or restart another look. */
export const tryMarkPlacements = (...args: Parameters<typeof markPlacements>) =>
  markPlacements(...args).pipe(
    Effect.catchTag("ConstellationTransferError", (error) =>
      Effect.logWarning(
        `Could not record the cleanup of ${args[1].join(", ")} (${args[2] ?? "settled"}): ${error.message}`
      )
    )
  );

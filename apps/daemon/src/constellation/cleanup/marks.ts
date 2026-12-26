import { type ConstellationTransferError, WorktreeRequest } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { pathCanonicalizer } from "../../git/WorktreeTracker.ts";
import {
  type CleaningMark,
  decodePlacement,
  encodePlacement,
  type TransferStorage,
} from "../transfers/storage.ts";

type Storage = Pick<TransferStorage["Service"], "get" | "placementsAfter" | "put">;

type Mark = CleaningMark | "removed" | null;

const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(WorktreeRequest));

/** Placements looked up between two chances for other fibers to run. */
const SLICE = 64;

/** One run's marks on the placements of the worktrees it cleans. */
export interface PlacementMarks {
  /**
   * Records how far a cleanup got with `worktrees`, for a Daemon that restarts before it ends
   * (`resume.ts`): waiting for its look, being removed, neither (null), or removed for good.
   * Answers how many open placements of Polaris's own worktrees now carry the mark.
   */
  readonly mark: (
    worktrees: ReadonlyArray<string>,
    mark: Mark
  ) => Effect.Effect<number, ConstellationTransferError>;
  /** `mark` where a failure only costs the next cleanup or restart another look. */
  readonly tryMark: (worktrees: ReadonlyArray<string>, mark: Mark) => Effect.Effect<void>;
}

/**
 * Every mark covers the placements there are when it is written: it first indexes those made since
 * the last one. A path is looked up once, and later marks read only their own placements (V-7).
 */
export const placementMarks = (storage: Storage): PlacementMarks => {
  const canonical = pathCanonicalizer();
  const keysAt = new Map<string, Set<string>>();
  let indexed = 0;

  const indexNew = Effect.gen(function* () {
    let looked = 0;

    for (const { row, placement } of yield* storage.placementsAfter(indexed)) {
      if (!placement.removed) {
        if (++looked % SLICE === 0) yield* Effect.yieldNow;
        const path = canonical(placement.prepared.worktree);
        const keys = keysAt.get(path) ?? new Set();
        keysAt.set(path, keys.add(decodeRequest(placement.request).key));
      }

      // Never back: another fiber may have indexed further meanwhile.
      indexed = Math.max(indexed, row);
    }
  });

  /** Whether the placement is open and Polaris's own, and so carries `mark` now. */
  const markOne = Effect.fnUntraced(function* (key: string, mark: Mark) {
    const stored = yield* storage.get("placements", key);

    if (stored === null) return false;
    const { cleaning, ...placement } = decodePlacement(stored);

    if (placement.removed) return false;
    const { managed } = placement.prepared;

    // Another cleanup that is already removing it says more than this one's wait.
    if (cleaning === (mark ?? undefined) || (mark === "pending" && cleaning === "removing"))
      return managed;

    yield* storage.put(
      "placements",
      key,
      encodePlacement(
        mark === "removed"
          ? { ...placement, removed: true }
          : { ...placement, ...(mark !== null && { cleaning: mark }) }
      )
    );

    return managed;
  });

  const mark = Effect.fnUntraced(function* (worktrees: ReadonlyArray<string>, to: Mark) {
    yield* indexNew;
    let marked = 0;

    for (const path of new Set(worktrees.map(canonical)))
      for (const key of keysAt.get(path) ?? []) if (yield* markOne(key, to)) marked++;

    return marked;
  });

  return {
    mark,
    tryMark: (worktrees, to) =>
      mark(worktrees, to).pipe(
        Effect.asVoid,
        Effect.catchTag("ConstellationTransferError", (error) =>
          Effect.logWarning(
            `Could not record the cleanup of ${worktrees.join(", ")} (${to ?? "settled"}): ${error.message}`
          )
        )
      ),
  };
};

import { type ConstellationTransferError, WorktreeRequest } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { pathCanonicalizer } from "../../git/WorktreeTracker.ts";
import {
  type CleaningMark,
  decodePlacement,
  encodePlacement,
  type TransferStorage,
} from "../transfers/storage.ts";

type Storage = Pick<TransferStorage["Service"], "get" | "placements" | "put">;

type Mark = CleaningMark | "removed" | null;

const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(WorktreeRequest));

/** Placements looked up between two chances for other fibers to run. */
const SLICE = 64;

/** One run's marks on the placements of the worktrees it cleans. */
export interface PlacementMarks {
  /**
   * Records how far a cleanup got with `worktrees`, for a Daemon that restarts before it ends
   * (`resume.ts`): waiting for its look, being removed, neither (null), or removed for good.
   */
  readonly mark: (
    worktrees: ReadonlyArray<string>,
    mark: Mark
  ) => Effect.Effect<void, ConstellationTransferError>;
  /** `mark` where a failure only costs the next cleanup or restart another look. */
  readonly tryMark: (worktrees: ReadonlyArray<string>, mark: Mark) => Effect.Effect<void>;
}

/** The first mark looks every open placement's path up; later ones read only their own (V-7). */
export const placementMarks = (storage: Storage): PlacementMarks => {
  const canonical = pathCanonicalizer();
  let keysAt: ReadonlyMap<string, ReadonlyArray<string>> | undefined;

  const index = Effect.gen(function* () {
    const keys = new Map<string, Array<string>>();
    let looked = 0;

    for (const placement of yield* storage.placements) {
      if (placement.removed) continue;

      if (++looked % SLICE === 0) yield* Effect.yieldNow;
      const path = canonical(placement.prepared.worktree);
      const { key } = decodeRequest(placement.request);
      const same = keys.get(path);

      if (same === undefined) keys.set(path, [key]);
      else same.push(key);
    }

    return keys;
  });

  const markOne = Effect.fnUntraced(function* (key: string, mark: Mark) {
    const stored = yield* storage.get("placements", key);

    if (stored === null) return;
    const { cleaning, ...placement } = decodePlacement(stored);

    if (placement.removed) return;

    // Another cleanup that is already removing it says more than this one's wait.
    if (cleaning === (mark ?? undefined) || (mark === "pending" && cleaning === "removing")) return;

    yield* storage.put(
      "placements",
      key,
      encodePlacement(
        mark === "removed"
          ? { ...placement, removed: true }
          : { ...placement, ...(mark !== null && { cleaning: mark }) }
      )
    );
  });

  const mark = Effect.fnUntraced(function* (worktrees: ReadonlyArray<string>, to: Mark) {
    keysAt ??= yield* index;

    for (const path of new Set(worktrees.map(canonical)))
      for (const key of keysAt.get(path) ?? []) yield* markOne(key, to);
  });

  return {
    mark,
    tryMark: (worktrees, to) =>
      mark(worktrees, to).pipe(
        Effect.catchTag("ConstellationTransferError", (error) =>
          Effect.logWarning(
            `Could not record the cleanup of ${worktrees.join(", ")} (${to ?? "settled"}): ${error.message}`
          )
        )
      ),
  };
};

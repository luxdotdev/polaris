/**
 * What the rail's Changes block shows (10-4), from the diff of the scope shown and the last
 * answer it listed for that scope. git.status is the working tree, never this session's diff.
 */
import { Data } from "effect";
import type { DiffFile } from "../../model/diff.ts";
import type { DiffState } from "../../turnDiff.ts";

export type RailChangesView = Data.TaggedEnum<{
  Loading: Record<never, never>;
  NoChanges: Record<never, never>;
  Files: { readonly files: ReadonlyArray<DiffFile> };
  TooMany: Record<never, never>;
  Unavailable: Record<never, never>;
}>;

export const RailChangesView = Data.taggedEnum<RailChangesView>();

/** The last answer that wasn't loading or a failure, for the same session and scope. */
export type HeldDiff = Exclude<DiffState, { readonly kind: "loading" | "error" }> | null;

export interface RailChangesInput {
  readonly live: DiffState;
  readonly held: HeldDiff;
  /** The session has no Turn yet. */
  readonly noTurns: boolean;
}

const settled = (state: NonNullable<HeldDiff>): RailChangesView => {
  if (state.kind === "too-large") return RailChangesView.TooMany();

  return state.files.length === 0
    ? RailChangesView.NoChanges()
    : RailChangesView.Files({ files: state.files });
};

export const railChangesOf = ({ live, held, noTurns }: RailChangesInput): RailChangesView => {
  if (noTurns) return RailChangesView.NoChanges();

  if (live.kind === "ready" || live.kind === "too-large") return settled(live);

  // A refetch, loading or failed, keeps what was listed for this scope.
  if (held !== null) return settled(held);

  return live.kind === "loading" ? RailChangesView.Loading() : RailChangesView.Unavailable();
};

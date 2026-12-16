/**
 * What Home shows with nothing to list (MX-AV, MX-C), as one view: every empty, with the words
 * it needs, decided here and rendered through one exhaustive match.
 */
import { Data, Match } from "effect";
import type { HomeEmpty, Unreachable } from "./home.ts";

export type EmptyView = Data.TaggedEnum<{
  /** No Host is known yet: link this iPhone. */
  NoHosts: Record<never, never>;
  /** A connected Host's first snapshot is on its way. */
  Loading: Record<never, never>;
  /** No Host reached this launch: a Host's own failure, and whether Polaris still tries. */
  Unreachable: { readonly unreachable: Unreachable };
  /** A Daemon refused its feed: its words, named by Host when there are several; null if unsaid. */
  Refused: { readonly failure: string | null };
  NoSessions: Record<never, never>;
  /** Agent sessions exist, none in the chosen workspace. */
  Filtered: { readonly workspace: string | null };
  /** Neither Home nor Shared with you has a row matching the search. */
  NoMatches: Record<never, never>;
}>;

export const EmptyView = Data.taggedEnum<EmptyView>();

export const emptyViewOf = (input: {
  readonly empty: HomeEmpty | "no-matches";
  readonly unreachable: Unreachable;
  readonly refusal: string | null;
  readonly workspace: string | null;
}): EmptyView =>
  Match.value(input.empty).pipe(
    Match.when("no-hosts", () => EmptyView.NoHosts()),
    Match.when("loading", () => EmptyView.Loading()),
    Match.when("unreachable", () => EmptyView.Unreachable({ unreachable: input.unreachable })),
    Match.when("refused", () => EmptyView.Refused({ failure: input.refusal })),
    Match.when("no-sessions", () => EmptyView.NoSessions()),
    Match.when("filtered", () => EmptyView.Filtered({ workspace: input.workspace })),
    Match.when("no-matches", () => EmptyView.NoMatches()),
    Match.exhaustive
  );

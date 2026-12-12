/**
 * The Review header's Merge and Reviewers (08-11), from the pull request's actions alone: still
 * loading, unavailable (with Retry, unlike an account that can't merge), or ready, possibly
 * not refreshed since a later fetch failed. Pure.
 */
import { Data, Match } from "effect";
import type { IpcError } from "../../../../../shared/api.ts";
import type { PullActionsView } from "../../../../../shared/githubActions.ts";
import type { ActionsState } from "../data/store.ts";
import { type MergeButton, mergeButton } from "./merge.ts";

export type HeaderView = Data.TaggedEnum<{
  Loading: Record<never, never>;
  Unavailable: { readonly error: IpcError };
  Ready: {
    readonly actions: PullActionsView;
    readonly merge: MergeButton;
    /** The Reviewers control shows: the pull request is open. */
    readonly reviewers: boolean;
    /** Reviewers can be asked from here (and the palette). */
    readonly request: boolean;
    /** The refresh after this view failed, so it may be out of date. */
    readonly stale: IpcError | null;
  };
}>;

export const HeaderView = Data.taggedEnum<HeaderView>();

const ready = (view: PullActionsView, stale: IpcError | null) => {
  const open = view.merge.state === "open";

  return HeaderView.Ready({
    actions: view,
    merge: mergeButton(view.merge),
    reviewers: open,
    request: open && view.reviewers.canRequest,
    stale,
  });
};

export const headerViewOf = (state: ActionsState): HeaderView =>
  Match.value(state).pipe(
    Match.discriminatorsExhaustive("kind")({
      loading: () => HeaderView.Loading(),
      failed: ({ error }) => HeaderView.Unavailable({ error }),
      ok: ({ view, refreshFailed }) => ready(view, refreshFailed),
    })
  );

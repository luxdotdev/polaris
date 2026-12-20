/**
 * What the Stats popover and the completion card show (02-9): one view from what the stats
 * request has seen, so a new revision refreshes in place and a failure keeps the last stats.
 */
import type { FeedState } from "@polaris/view-state";
import { Data, Option } from "effect";
import type { ConstellationStatsView, IpcError } from "../../../../shared/api.ts";

export type StatsView = Data.TaggedEnum<{
  /** Nothing read yet for this graph. */
  Reading: Record<never, never>;
  /** `refreshing`: these are an earlier revision's, and the current one is being asked. */
  Ready: { readonly view: ConstellationStatsView; readonly refreshing: boolean };
  /** The last ask failed; `last` is what was read before it, if anything. */
  Failed: { readonly error: IpcError; readonly last: ConstellationStatsView | null };
}>;

export const StatsView = Data.taggedEnum<StatsView>();

export const statsViewOf = (feed: FeedState<ConstellationStatsView, IpcError>): StatsView => {
  const error = Option.flatten(feed.end);
  const last = Option.getOrNull(feed.value);

  if (Option.isSome(error)) return StatsView.Failed({ error: error.value, last });

  return last === null
    ? StatsView.Reading()
    : StatsView.Ready({ view: last, refreshing: Option.isNone(feed.end) });
};

/** The stats on show in `view`, if any. */
export const shownStats = (view: StatsView): ConstellationStatsView | null =>
  StatsView.$match(view, {
    Reading: () => null,
    Ready: ({ view: stats }) => stats,
    Failed: ({ last }) => last,
  });

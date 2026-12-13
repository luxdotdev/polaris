/**
 * What the Logbook tab shows (02-1): one view from the Host's reach and what the Logbook feed
 * has seen, so the note field, its key and the header read the same state as the body.
 */
import type { FeedState } from "@polaris/view-state";
import { Data, Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import { emptyLog, type LogbookLog } from "./logbook.ts";

/** Whether the Lead's Host can serve its Logbook now. */
export type LogbookReach = "live" | "unsupported" | "offline";

export type LogbookView = Data.TaggedEnum<{
  Offline: Record<never, never>;
  /** The Lead's Host is connected but its Daemon has no Logbook. */
  Unsupported: Record<never, never>;
  Reading: Record<never, never>;
  /** The feed is open: entries update as they're written. */
  Live: { readonly log: LogbookLog };
  /** The feed ended (cleanly, or with `error`): what it had stays, with Read again. */
  Stopped: { readonly log: LogbookLog; readonly error: IpcError | null };
  /** It failed before anything arrived: why, with Read again. */
  Failed: { readonly error: IpcError };
}>;

export const LogbookView = Data.taggedEnum<LogbookView>();

export const logbookViewOf = (
  reach: LogbookReach,
  feed: FeedState<LogbookLog, IpcError>
): LogbookView => {
  if (reach === "offline") return LogbookView.Offline();

  if (reach === "unsupported") return LogbookView.Unsupported();
  const error = Option.getOrNull(Option.flatten(feed.end));

  if (Option.isNone(feed.value)) {
    if (error !== null) return LogbookView.Failed({ error });

    return Option.isSome(feed.end)
      ? LogbookView.Stopped({ log: emptyLog, error: null })
      : LogbookView.Reading();
  }

  return Option.isSome(feed.end)
    ? LogbookView.Stopped({ log: feed.value.value, error })
    : LogbookView.Live({ log: feed.value.value });
};

/** The log on show, if the view shows entries at all. */
export const shownLog = (view: LogbookView): LogbookLog | null =>
  LogbookView.$is("Live")(view) || LogbookView.$is("Stopped")(view) ? view.log : null;

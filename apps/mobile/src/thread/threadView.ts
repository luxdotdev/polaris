/**
 * What the thread screen shows, decided once from the Host, the thread's controller, its feed
 * and the grace timers (ADR 0145); the feed and the Host resolve through `resourceOf`.
 */
import { Data, Option } from "effect";
import {
  type FeedState,
  feedEnd,
  feedStart,
  feedValue,
  ResourceView,
  resourceOf,
} from "@polaris/view-state";
import type { SessionFold } from "./fold.ts";

/** Why there is no transcript to show. */
export type MissingView = Data.TaggedEnum<{
  Unlinked: Record<never, never>;
  /** Quiet, for the first moments: most threads open before anything needs saying. */
  Opening: Record<never, never>;
  Connecting: Record<never, never>;
  /** The Host is away and nothing arrived yet: "Reconnecting to <host>…" with Retry now. */
  Reconnecting: Record<never, never>;
  /** The feed ended before its first Snapshot. */
  Failed: { readonly reason: string };
}>;

export const MissingView = Data.taggedEnum<MissingView>();

/** The line over the composer while a transcript shows. */
export type ThreadLine = Data.TaggedEnum<{
  Live: Record<never, never>;
  Reconnecting: Record<never, never>;
  /** The feed ended after its Snapshot: what shows is no longer live. */
  Stopped: { readonly reason: string };
}>;

export const ThreadLine = Data.taggedEnum<ThreadLine>();

export type ThreadView = Data.TaggedEnum<{
  Missing: { readonly why: MissingView };
  Thread: { readonly fold: SessionFold; readonly line: ThreadLine };
}>;

export const ThreadView = Data.taggedEnum<ThreadView>();

export interface ThreadViewInput {
  readonly linked: boolean;
  /** The controller's fold: the transcript, once its Snapshot arrived. */
  readonly fold: SessionFold | null;
  /** The controller's failure: its feed ended. */
  readonly failure: string | null;
  /** Nothing to show for the grace period (`useAfter`). */
  readonly slow: boolean;
  /** The Host has been away for the grace period (`useAfter`). */
  readonly away: boolean;
}

const feedOf = (
  fold: SessionFold | null,
  failure: string | null
): FeedState<SessionFold, string> => {
  const opened = feedStart<SessionFold, string>();
  const seen = fold === null ? opened : feedValue(opened, fold);

  return failure === null ? seen : feedEnd(seen, failure);
};

const missing = (why: MissingView) => ThreadView.Missing({ why });

/** The transcript, or why there is none; Away wins, as in `resourceOf`. */
const resolve = (view: ResourceView<SessionFold, string>, slow: boolean): ThreadView =>
  ResourceView.$match(view, {
    Loading: () => missing(slow ? MissingView.Connecting() : MissingView.Opening()),
    Ready: ({ value }) => ThreadView.Thread({ fold: value, line: ThreadLine.Live() }),
    // Unreachable: no fold counts as empty, a turnless thread shows "No turns yet".
    Empty: () => missing(MissingView.Opening()),
    Failed: ({ error, last }) =>
      Option.match(last, {
        onNone: () => missing(MissingView.Failed({ reason: error })),
        onSome: (fold) => ThreadView.Thread({ fold, line: ThreadLine.Stopped({ reason: error }) }),
      }),
    Away: ({ last }) =>
      Option.match(last, {
        onNone: () => missing(MissingView.Reconnecting()),
        onSome: (fold) => ThreadView.Thread({ fold, line: ThreadLine.Reconnecting() }),
      }),
  });

export const threadViewOf = (input: ThreadViewInput): ThreadView =>
  input.linked
    ? resolve(
        resourceOf<SessionFold, string>(
          feedOf(input.fold, input.failure),
          input.away ? "reconnecting" : "connected"
        ),
        input.slow
      )
    : missing(MissingView.Unlinked());

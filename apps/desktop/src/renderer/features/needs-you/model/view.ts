/**
 * What Needs You shows in the app (07-5, ADR 0145): the title bar's badge, the sidebar tab's
 * badge, the popover and the sidebar inbox all read this one view, so they agree on what waits.
 * The Dock badge and the menu bar star keep counting by Session State (`Inbox.count`).
 */
import { Data } from "effect";

export interface NeedsYouInput {
  /** Sessions waiting on a request, not shown under a Lead. */
  readonly waiting: number;
  /** Constellation items, each a card under its Lead. */
  readonly constellation: number;
  /** Failed, In Terminal and Interrupted sessions ("Also waiting on you"). */
  readonly also: number;
  /** Answers another device gave, still fresh. */
  readonly answered: number;
  /** Review requests on GitHub. */
  readonly reviews: number;
}

export type NeedsYouView = Data.TaggedEnum<{
  /** Nothing waits and there's no news: the sidebar's empty state. */
  Nothing: Record<never, never>;
  /** Nothing waits, but there are answers from elsewhere or review requests to show. */
  News: Record<never, never>;
  /** Cards wait on you; `count` is how many, one per card or popover row. */
  Waiting: {
    readonly count: number;
    /** "Sessions" heads the plain sessions when Constellation groups come first. */
    readonly sessionsHeading: boolean;
    readonly alsoHeading: boolean;
  };
}>;

export const NeedsYouView = Data.taggedEnum<NeedsYouView>();

export const needsYouViewOf = (input: NeedsYouInput): NeedsYouView => {
  const count = input.waiting + input.constellation + input.also;

  if (count > 0)
    return NeedsYouView.Waiting({
      count,
      sessionsHeading: input.waiting > 0 && input.constellation > 0,
      alsoHeading: input.also > 0,
    });

  return input.answered + input.reviews > 0 ? NeedsYouView.News() : NeedsYouView.Nothing();
};

/** The badge's number: zero hides it. */
export const badgeOf = (view: NeedsYouView): number =>
  NeedsYouView.$is("Waiting")(view) ? view.count : 0;

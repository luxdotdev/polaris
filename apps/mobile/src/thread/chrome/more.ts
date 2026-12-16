/**
 * The thread chrome's More menu and Jump to latest (ENG-1660): More holds the owner's Review, once a
 * Turn has ended, and Share, as on the Desktop App's menu; with nothing in it, there is no More.
 */

export interface MoreItem {
  readonly label: string;
  readonly onPress: () => void;
}

/** More's items; null when there are none (a Teammate, a loading or missing session). */
export const moreMenu = (
  owner: boolean,
  reviewable: boolean,
  onReview: () => void,
  onShare: () => void
): ReadonlyArray<MoreItem> | null =>
  owner
    ? [
        ...(reviewable ? [{ label: "Open review", onPress: onReview }] : []),
        { label: "Share…", onPress: onShare },
      ]
    : null;

/** Jump to latest's scroll: back to the newest end, cut under Reduce Motion. */
export const jumpToLatest = (reduced: boolean) => ({ offset: 0, animated: !reduced });

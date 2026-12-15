/**
 * The file pager's geometry, from the size of the pane it sits in rather than the window: on an
 * unfolded Duo a Review holds one half, and its pages must be that half's width.
 */
export interface PagerGeometry {
  /** Before and after side by side when the pane is wider than tall (MX-R), else one column. */
  readonly layout: "split" | "unified";
  /** The screen's side padding, clear of the safe area when split. */
  readonly side: number;
  readonly pageWidth: number;
}

export const pagerGeometry = (
  pane: { readonly width: number; readonly height: number },
  insets: { readonly left: number; readonly right: number }
): PagerGeometry => {
  const layout = pane.width > pane.height ? "split" : "unified";
  const side = layout === "split" ? Math.max(insets.left, insets.right, 16) : 0;

  return { layout, side, pageWidth: Math.max(0, pane.width - side * 2) };
};

/** Which page a pager scrolled `x` points across shows. */
export const pageAt = (x: number, width: number, count: number): number =>
  Math.min(Math.max(0, Math.round(x / Math.max(1, width))), Math.max(0, count - 1));

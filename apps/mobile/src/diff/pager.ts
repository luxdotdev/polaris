/**
 * The file pager's geometry, from the size of the pane it sits in rather than the window: on an
 * unfolded Duo a Review holds one half, and its pages must be that half's width.
 */
export interface PagerGeometry {
  /** Before and after side by side when the pane is wider than tall (MX-R), else one column. */
  readonly layout: "split" | "unified";
  /**
   * Where the content stands inside the full-bleed screen, clear of the safe area in both modes;
   * it scrolls under the bottom, so the rows and the foot pad by `bottom` instead.
   */
  readonly viewport: {
    readonly top: number;
    readonly left: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly pageWidth: number;
}

/** Split keeps at least this much each side, safe area or not. */
const SPLIT_SIDE = 16;

export const pagerGeometry = (
  pane: { readonly width: number; readonly height: number },
  insets: {
    readonly top: number;
    readonly left: number;
    readonly right: number;
    readonly bottom: number;
  }
): PagerGeometry => {
  const layout = pane.width > pane.height ? "split" : "unified";
  const least = layout === "split" ? SPLIT_SIDE : 0;

  const viewport = {
    top: insets.top,
    left: Math.max(insets.left, least),
    right: Math.max(insets.right, least),
    bottom: insets.bottom,
  };

  return { layout, viewport, pageWidth: Math.max(0, pane.width - viewport.left - viewport.right) };
};

/** Which page a pager scrolled `x` points across shows. */
export const pageAt = (x: number, width: number, count: number): number =>
  Math.min(Math.max(0, Math.round(x / Math.max(1, width))), Math.max(0, count - 1));

/**
 * What a new geometry does to the pager: a change of layout rebuilds its pages (their rows
 * differ), while a new width only moves it back onto the page shown, keeping each page's place.
 */
export const reflow = (
  was: { readonly layout: PagerGeometry["layout"]; readonly pageWidth: number },
  now: { readonly layout: PagerGeometry["layout"]; readonly pageWidth: number },
  index: number
):
  | { readonly kind: "rebuild" }
  | { readonly kind: "keep" }
  | { readonly kind: "move"; readonly offset: number } => {
  if (was.layout !== now.layout) return { kind: "rebuild" };

  return was.pageWidth === now.pageWidth
    ? { kind: "keep" }
    : { kind: "move", offset: index * now.pageWidth };
};

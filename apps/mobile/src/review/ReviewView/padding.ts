/**
 * A Review's padding off the safe area: the top and both sides, so a bar or a sensor housing beside
 * the cover display in landscape never sits over Back. The action bar keeps clear of the bottom.
 */
export const screenPadding = (insets: {
  readonly top: number;
  readonly left: number;
  readonly right: number;
}) => ({ paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right });

/**
 * A tab root's foot (ENG-1693): where the horizon goes and how far the list stops short of the
 * foot, from where the tab bar sits, read off the insets rather than the device.
 */

/**
 * `over`: a bottom tab bar, the scene over the list's foot. `behind`: tabs in a rail or sidebar,
 * the scene behind the list. `none`: a state that raises the horizon draws its own.
 */
export type ScenePlace = "over" | "behind" | "none";

export interface TabFoot {
  readonly scene: ScenePlace;
  /** The list's bottom padding past the safe area: clear of the scene, or a small gap. */
  readonly contentBottom: number;
}

/** The gap under the last row when nothing sits at the foot but the home indicator. */
export const RAIL_GAP = 16;

export interface FootInput {
  /** The tab's own bottom inset: the home indicator, plus the tab bar when it sits at the foot. */
  readonly screenBottom: number;
  /** The same edge's inset outside the tab bar, or null where there is no tab bar to compare. */
  readonly windowBottom: number | null;
  /** False for a state that raises the horizon (MX-AV). */
  readonly scene: boolean;
  /** How far up the last row rests over a bottom tab bar (`HORIZON_INSET`). */
  readonly horizonInset: number;
}

/** A tab bar at the foot adds its height to the tab's bottom inset; a rail or sidebar adds none. */
export const tabBarAtFoot = (screenBottom: number, windowBottom: number | null): boolean =>
  windowBottom === null || screenBottom - windowBottom >= 1;

export const tabFootOf = ({
  screenBottom,
  windowBottom,
  scene,
  horizonInset,
}: FootInput): TabFoot => {
  const atFoot = tabBarAtFoot(screenBottom, windowBottom);
  const contentBottom = atFoot ? horizonInset : RAIL_GAP;

  if (!scene) return { scene: "none", contentBottom };

  return { scene: atFoot ? "over" : "behind", contentBottom };
};

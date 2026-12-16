/**
 * Which surface the floating chrome stands on (ENG-1660): Liquid Glass where iOS draws it, else the
 * plain panels P2 shipped (iOS before 26, Android, Reduce Transparency, a beta without the API).
 */

export type ChromeSurface = "glass" | "plain";

export interface GlassSupport {
  readonly platform: string;
  /** The app is built with Liquid Glass (`isLiquidGlassAvailable`). */
  readonly liquidGlass: boolean;
  /** The glass API exists at runtime; some iOS 26 betas lack it (`isGlassEffectAPIAvailable`). */
  readonly glassApi: boolean;
  readonly reduceTransparency: boolean;
}

export const chromeSurface = (support: GlassSupport): ChromeSurface =>
  support.platform === "ios" &&
  support.liquidGlass &&
  support.glassApi &&
  !support.reduceTransparency
    ? "glass"
    : "plain";

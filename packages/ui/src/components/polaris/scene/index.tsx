import type { HTMLAttributes } from "react";

import { cn } from "../../../lib/cn";
import { SceneLayer } from "./layer";

export { windowArt } from "./art";

/**
 * The full-bleed pixel scene: a night sky with Polaris in dark mode, a meadow at dawn in light.
 * Pinned to the window, so the horizon below continues it. Only in onboarding, first run and
 * stage empty states; never behind working surfaces. It lives
 * a little: stars twinkle, the lamp breathes, smoke drifts, and now and then a meteor or birds.
 */
export interface SceneProps extends HTMLAttributes<HTMLDivElement> {
  /**
   * What the art covers: the stage's box beside the sidebar and bars, or the whole window where
   * there are none (the Welcome).
   */
  readonly cover?: "stage" | "window";
}

export function Scene({ cover = "stage", className, children, ...props }: SceneProps) {
  return (
    <div
      data-slot="scene"
      data-scene-cover={cover}
      className={cn(
        "pixelated relative isolate overflow-hidden bg-(image:--scene) bg-fixed bg-no-repeat [background-position:var(--scene-art-x)_100%] [background-size:var(--scene-art-w)_auto]",
        className
      )}
      {...props}
    >
      <SceneLayer />
      {children}
    </div>
  );
}

export interface ClearingProps extends HTMLAttributes<HTMLDivElement> {
  /** Extra room around the text block; DESIGN.md sizes the clearing to the text plus 80px. */
  readonly bleed?: number;
}

/**
 * rule/scene-text-contrast: text set directly on a scene sits on a solid radial vignette of
 * the scene's darkest colour. Secondary lines on it use text-default, not text-subtle.
 */
export function Clearing({ bleed = 80, className, children, style, ...props }: ClearingProps) {
  return (
    <div data-slot="clearing" className={cn("relative", className)} style={style} {...props}>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -z-10"
        style={{
          inset: -bleed,
          background:
            "radial-gradient(closest-side, color-mix(in oklab, var(--scene-clearing) 90%, transparent) 55%, transparent)",
        }}
      />
      {children}
    </div>
  );
}

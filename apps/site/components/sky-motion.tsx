"use client";

import { SceneLayer } from "@polaris/ui/scene-motion";

/**
 * The sky's ambient life, as in the app's new-session scene: stars twinkle, the lamp breathes,
 * smoke drifts, now and then a meteor or birds. Still under Reduce Motion and off screen.
 */
export function SkyMotion({ keepOut }: { readonly keepOut: string }) {
  return <SceneLayer placement="element" keepOut={keepOut} />;
}

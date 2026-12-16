/** The colour pairs the app's layouts hand the navigators (app/), measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, type Paint } from "./pairs.ts";
import { DIVIDER, SURFACE } from "./reasons.ts";

const ROOT = "app/_layout.tsx";

const TABS = "app/(tabs)/_layout.tsx";

/** Files that only lay down a surface (dev galleries included); their content registers itself. */
const SURFACES: ReadonlyArray<readonly [file: string, paints: ReadonlyArray<Paint>]> = [
  ["App.tsx", ["ground"]],
  ["celestial/dev.tsx", ["ground"]],
  ["composer/Gallery.tsx", ["ground"]],
  ["constellation/ConstellationScreen/Gallery.tsx", ["ground"]],
  ["home/ui/Gallery.tsx", ["ground", "raised"]],
  ["horizon/index.tsx", ["ground"]],
  ["horizon/tab.tsx", ["ground"]],
  ["review/ReviewScreen/Gate.tsx", ["ground", "well"]],
  ["review/gallery/Gallery.tsx", ["ground"]],
  ["thread/ThreadGallery.tsx", ["ground"]],
  ["visualization/VisualizationFrame.tsx", ["panel"]],
];

export const APP_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(ROOT, "the navigators' header text", "text", ["textStrong"]),
  ...onAnySurface(ROOT, "screen and sheet grounds", "exempt", ["ground", "panel"], {
    reason: SURFACE,
  }),
  ...onAnySurface(ROOT, "the header's edge", "exempt", ["hairline"], { reason: DIVIDER }),
  ...onAnySurface(TABS, "the selected tab's tint", "symbol", ["textStrong"]),
  ...SURFACES.flatMap(([file, paints]) =>
    onAnySurface(file, "its surface", "exempt", paints, { reason: SURFACE })
  ),
  ...onAnySurface("home/ui/Gallery.tsx", "captions", "text", ["textSubtle", "textStrong"]),
];

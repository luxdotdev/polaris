import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { homeFootOf, RAIL_GAP } from "./foot.ts";

const HORIZON_INSET = 140;

// Bottom insets read on the iPhone Duo simulator (iOS 27.1): the tab's own, and the window's.
const COVER_RAIL = { screenBottom: 34, windowBottom: 34 };

const TALL_PANE_BAR = { screenBottom: 83, windowBottom: 0 };

const PHONE_BAR = { screenBottom: 83, windowBottom: 34 };

describe("homeFootOf", () => {
  test("on the cover display's rail the scene goes behind and the list runs to the safe area", () => {
    expect(homeFootOf({ ...COVER_RAIL, scene: true, horizonInset: HORIZON_INSET })).toEqual({
      scene: "behind",
      contentBottom: RAIL_GAP,
    });
  });

  test("over a bottom tab bar the scene stays over the foot and the last row rests above it", () => {
    for (const bar of [TALL_PANE_BAR, PHONE_BAR]) {
      expect(homeFootOf({ ...bar, scene: true, horizonInset: HORIZON_INSET })).toEqual({
        scene: "over",
        contentBottom: HORIZON_INSET,
      });
    }
  });

  test("every inset pair: a band is reserved exactly when the tab bar adds to the bottom inset", () => {
    forEveryCombination(
      {
        screenBottom: [0, 20, 34, 83, 117],
        windowBottom: [null, 0, 20, 34],
        scene: [true, false],
      },
      ({ screenBottom, windowBottom, scene }) => {
        if (windowBottom !== null && screenBottom < windowBottom) return;

        const foot = homeFootOf({ screenBottom, windowBottom, scene, horizonInset: HORIZON_INSET });
        const barAtFoot = windowBottom === null || screenBottom > windowBottom;

        expect(foot.contentBottom).toBe(barAtFoot ? HORIZON_INSET : RAIL_GAP);

        if (!scene) expect(foot.scene).toBe("none");
        else expect(foot.scene).toBe(barAtFoot ? "over" : "behind");
      }
    );
  });
});

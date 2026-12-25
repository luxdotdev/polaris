import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { BrowserBounds } from "../../shared/browserContract.ts";
import { keyAt, layoutOf, type Places, type WindowPlace } from "./places.ts";
import { sid } from "./screen.testing.ts";

const AREA: BrowserBounds = { x: 0, y: 40, width: 800, height: 600 };

/** A menu over the page. */
const COVERED: BrowserBounds = { x: 0, y: 0, width: 0, height: 0 };

const A = { hostKey: "mac", sessionId: sid("a") };

const B = { hostKey: "mac", sessionId: sid("b") };

const WINDOWS: ReadonlyArray<Pick<WindowPlace, "bounds" | "visible"> | null> = [
  null,
  ...[null, COVERED, AREA].flatMap((bounds) =>
    [true, false].map((visible) => ({ bounds, visible }))
  ),
];

test("a session is drawn once, in its window while it has one, and claimed only while on screen", () => {
  forEveryCombination(
    { output: [null, A, B], a: WINDOWS, b: WINDOWS, outputBounds: [AREA, COVERED] },
    ({ output, a, b, outputBounds }) => {
      const windows = new Map(
        [
          { at: A, window: a },
          { at: B, window: b },
        ].flatMap(({ at, window }) =>
          window === null ? [] : [[keyAt(at), { ...at, ...window }] as const]
        )
      );

      const places: Places = {
        output: output === null ? null : { ...output, bounds: outputBounds },
        windows,
      };

      const { shown, claimed } = layoutOf(places);

      const drawn = (at: typeof A) =>
        shown.flatMap((one) => (keyAt(one) === keyAt(at) ? [[one.surface, one.bounds]] : []));

      const inOutput = [A, B].filter((at) => at === output && !windows.has(keyAt(at)));
      const inWindows = [...windows.values()];

      expect(new Set(claimed.map(keyAt))).toEqual(
        new Set([...inOutput, ...inWindows.filter(({ visible }) => visible)].map(keyAt))
      );
      expect(claimed).toHaveLength(new Set(claimed.map(keyAt)).size);

      for (const at of inOutput) expect(drawn(at)).toEqual([["output", outputBounds]]);

      for (const at of inWindows)
        expect(drawn(at)).toEqual(at.bounds === null ? [] : [["window", at.bounds]]);

      expect(shown).toHaveLength(
        inOutput.length + inWindows.filter(({ bounds }) => bounds !== null).length
      );
    }
  );
});

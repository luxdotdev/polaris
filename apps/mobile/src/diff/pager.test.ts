import { describe, expect, test } from "bun:test";
import { devPosture, paneInsets, type Rect } from "../duo/posture.ts";
import { pageAt, pagerGeometry, reflow } from "./pager.ts";

const none = { top: 0, left: 0, right: 0, bottom: 0 };

/** The content's rectangle in window points, for a pane at `origin`. */
const viewportRect = (pane: Rect, insets: Parameters<typeof pagerGeometry>[1]): Rect => {
  const { viewport, pageWidth } = pagerGeometry(pane, insets);

  return {
    x: pane.x + viewport.left,
    y: pane.y + viewport.top,
    width: pageWidth,
    height: pane.height - viewport.top - viewport.bottom,
  };
};

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe("pagerGeometry", () => {
  test("in one half of the unfolded Duo, pages are that half's width and one swipe is one file", () => {
    const posture = devPosture("unfolded", { width: 951, height: 669 });
    const half = posture.kind === "unfolded" ? posture.first : null;
    const geometry = pagerGeometry(half ?? { width: 0, height: 0 }, none);

    expect(geometry.layout).toBe("unified");
    expect(geometry.pageWidth).toBe(476);
    expect(pageAt(geometry.pageWidth * 2, geometry.pageWidth, 5)).toBe(2);
  });

  // The simulator's reports (P0's posture log): the window, its safe area and its housings.
  test.each([
    [
      "folded cover upright, bar and housing on the right (unified)",
      { width: 466, height: 678 },
      { x: 0, y: 0, width: 466, height: 678 },
      { top: 0, bottom: 34, left: 0, right: 84 },
      [
        { x: 399.67, y: 29.33, width: 37, height: 37 },
        { x: 382, y: 0, width: 84, height: 174 },
      ],
    ],
    [
      "the first pane while the fold turns, under the top band (split)",
      { width: 669, height: 951 },
      { x: 0, y: 0, width: 669, height: 455.5 },
      { top: 82, bottom: 34, left: 0, right: 0 },
      [{ x: 525, y: 0, width: 144, height: 82 }],
    ],
    [
      "inner wide, the housing at the bottom right (second pane, unified)",
      { width: 951, height: 669 },
      { x: 434, y: 0, width: 517, height: 669 },
      { top: 0, bottom: 34, left: 0, right: 84 },
      [{ x: 827, y: 585, width: 124, height: 84 }],
    ],
  ] as const)(
    "%s: the content and its controls stay clear of every housing",
    (_, window, pane, insets, housings) => {
      const edges = paneInsets(pane, window, insets, housings);
      const content = viewportRect(pane, edges);

      for (const housing of housings) expect(overlaps(content, housing)).toBe(false);
    }
  );

  test("the fold-turn pane is split and keeps the top band clear", () => {
    const geometry = pagerGeometry(
      { width: 669, height: 455.5 },
      { top: 82, left: 0, right: 0, bottom: 0 }
    );

    expect(geometry.layout).toBe("split");
    expect(geometry.viewport.top).toBe(82);
  });

  test("a split pane keeps at least 16pt each side, a unified one only the safe area", () => {
    expect(pagerGeometry({ width: 951, height: 669 }, none).pageWidth).toBe(919);
    expect(
      pagerGeometry({ width: 466, height: 678 }, { top: 0, left: 0, right: 84, bottom: 34 })
        .pageWidth
    ).toBe(382);
  });
});

describe("reflow", () => {
  test("a new width keeps the pages and moves the pager onto the file shown", () => {
    expect(
      reflow({ layout: "unified", pageWidth: 434 }, { layout: "unified", pageWidth: 335 }, 2)
    ).toEqual({
      kind: "move",
      offset: 670,
    });
  });

  test("a new layout rebuilds the pages; the same geometry leaves them be", () => {
    expect(
      reflow({ layout: "unified", pageWidth: 434 }, { layout: "split", pageWidth: 919 }, 1).kind
    ).toBe("rebuild");
    expect(
      reflow({ layout: "split", pageWidth: 919 }, { layout: "split", pageWidth: 919 }, 1).kind
    ).toBe("keep");
  });
});

describe("pageAt", () => {
  test("rounds to the nearest page and stays within the files", () => {
    expect(pageAt(250, 476, 3)).toBe(1);
    expect(pageAt(-40, 476, 3)).toBe(0);
    expect(pageAt(5000, 476, 3)).toBe(2);
  });
});

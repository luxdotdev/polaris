import { describe, expect, test } from "bun:test";
import { devPosture } from "../duo/posture.ts";
import { pageAt, pagerGeometry } from "./pager.ts";

const none = { left: 0, right: 0 };

describe("pagerGeometry", () => {
  test("in one half of the unfolded Duo, pages are that half's width and one swipe is one file", () => {
    const posture = devPosture("unfolded", { width: 951, height: 669 });
    const half = posture.kind === "unfolded" ? posture.first : null;
    const geometry = pagerGeometry(half ?? { width: 0, height: 0 }, none);

    expect(geometry).toEqual({ layout: "unified", side: 0, pageWidth: 476 });
    expect(pageAt(geometry.pageWidth * 2, geometry.pageWidth, 5)).toBe(2);
  });

  test("a pane wider than tall splits, its sides clear of a bar's inset", () => {
    expect(pagerGeometry({ width: 874, height: 402 }, { left: 84, right: 0 })).toEqual({
      layout: "split",
      side: 84,
      pageWidth: 706,
    });
  });

  test("a split pane keeps at least 16pt each side", () => {
    expect(pagerGeometry({ width: 951, height: 669 }, none).pageWidth).toBe(919);
  });
});

describe("pageAt", () => {
  test("rounds to the nearest page and stays within the files", () => {
    expect(pageAt(250, 476, 3)).toBe(1);
    expect(pageAt(-40, 476, 3)).toBe(0);
    expect(pageAt(5000, 476, 3)).toBe(2);
  });
});

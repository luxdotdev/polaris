import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import type { Hinge } from "expo-hinge";
import type { Route } from "../navigation/route.ts";
import { arrangementOf } from "./arrangement.ts";
import {
  devReport,
  type LayoutMetrics,
  postureOf,
  decodeMetrics,
  type ReservedRegion,
} from "./posture.ts";

// The Duo's inner display, landscape (D6) and portrait, and its cover display.
const wide = { width: 951, height: 669 };

const tall = { width: 669, height: 951 };

const cover = { width: 402, height: 874 };

const verticalFold: ReservedRegion = { kind: "division", x: 455.5, y: 0, width: 40, height: 669 };

const horizontalFold: ReservedRegion = {
  kind: "division",
  x: 0,
  y: 455.5,
  width: 669,
  height: 40,
};

const metrics = (
  size: { readonly width: number; readonly height: number },
  overrides: Partial<LayoutMetrics> = {}
): LayoutMetrics => ({
  ...size,
  horizontalSizeClass: "regular",
  verticalBarEdge: "none",
  safeArea: { top: 24, bottom: 20, left: 0, right: 0 },
  reservedRegions: [],
  ...overrides,
});

const open: Hinge = { status: "fullyOpen", angle: 180 };

const halfOpen: Hinge = { status: "partiallyOpen", angle: 110 };

const thread: Route = { screen: "thread", hostId: "h", sessionId: "s" };

describe("postureOf", () => {
  test("unfolded with the hinge still silent at launch, the thread takes two panes", () => {
    const silent = metrics(wide, { reservedRegions: [verticalFold] });

    expect(arrangementOf(postureOf(silent, null), thread)).toEqual({
      kind: "output",
      first: { x: 0, y: 0, width: 455.5, height: 669 },
      second: { x: 495.5, y: 0, width: 455.5, height: 669 },
    });
  });

  test("a hinge that reports no hinge at all still gets two panes from the window", () => {
    const noHinge = metrics(wide, { hasHinge: false, reservedRegions: [verticalFold] });

    expect(postureOf(noHinge, null).kind).toBe("unfolded");
  });

  test("with no fold reported, a wide regular window splits down the middle, side by side", () => {
    expect(postureOf(metrics(wide, { hasHinge: true }), open)).toEqual({
      kind: "unfolded",
      first: { x: 0, y: 0, width: 476, height: 669 },
      second: { x: 476, y: 0, width: 475, height: 669 },
      division: { x: 476, y: 0, width: 0, height: 669 },
    });
  });

  test("a tall one stacks, the first pane ending where the crease runs across (MR-3b)", () => {
    // The Duo simulator's open inner display held tall, as it reported it (ENG-1657).
    const reported = metrics(tall, {
      hasHinge: true,
      safeArea: { top: 82, bottom: 34, left: 0, right: 0 },
      reservedRegions: [{ kind: "occlusion", x: 525, y: 0, width: 144, height: 82 }],
    });

    expect(arrangementOf(postureOf(reported, open), thread)).toEqual({
      kind: "output",
      first: { x: 0, y: 0, width: 669, height: 476 },
      second: { x: 0, y: 476, width: 669, height: 475 },
    });
  });

  test("fully open over a lying fold, the thread pane ends at the fold and its Output is below", () => {
    const flat = metrics(tall, { hasHinge: true, reservedRegions: [horizontalFold] });

    expect(arrangementOf(postureOf(flat, open), thread)).toEqual({
      kind: "output",
      first: { x: 0, y: 0, width: 669, height: 455.5 },
      second: { x: 0, y: 495.5, width: 669, height: 455.5 },
    });
  });

  test("the middle is that of the usable width, beside a system bar", () => {
    const barred = metrics(wide, {
      verticalBarEdge: "left",
      safeArea: { top: 0, bottom: 20, left: 60, right: 0 },
    });

    const posture = postureOf(barred, open);

    expect(posture.kind === "unfolded" ? posture.division.x : null).toBe(506);
  });

  test.each([
    ["the compact cover display", metrics(cover, { horizontalSizeClass: "compact" }), open],
    [
      "a compact window, even over a fold",
      metrics(wide, { horizontalSizeClass: "compact", reservedRegions: [verticalFold] }),
      open,
    ],
    ["a regular window under 600pt", metrics({ width: 599, height: 900 }), null],
    [
      "600pt less the safe area",
      metrics({ width: 640, height: 900 }, { safeArea: { top: 0, bottom: 0, left: 41, right: 0 } }),
      null,
    ],
    ["no metrics yet", null, open],
  ] as const)("%s is a single pane", (_, input, hinge) => {
    expect(arrangementOf(postureOf(input, hinge), thread)).toEqual({ kind: "single" });
  });

  test("half-folded over a lying fold, the thread is the laptop", () => {
    const tabletop = metrics(tall, { hasHinge: true, reservedRegions: [horizontalFold] });

    expect(arrangementOf(postureOf(tabletop, halfOpen), thread)).toEqual({
      kind: "laptop",
      bottom: { x: 0, y: 495.5, width: 669, height: 455.5 },
      division: { x: 0, y: 455.5, width: 669, height: 40 },
    });
  });

  test("half-folded like a book stays side by side", () => {
    const book = metrics(wide, { hasHinge: true, reservedRegions: [verticalFold] });

    expect(postureOf(book, halfOpen).kind).toBe("unfolded");
  });

  test("a fold at the window's edge is ignored, and the halves meet in the middle", () => {
    const edge: ReservedRegion = { kind: "division", x: 911, y: 0, width: 40, height: 669 };

    const posture = postureOf(metrics(wide, { reservedRegions: [edge] }), open);

    expect(posture.kind === "unfolded" ? posture.division.x : null).toBe(476);
  });
});

describe("decodeMetrics", () => {
  test("reads the native view's event, and refuses anything else", () => {
    const event = { ...metrics(wide, { reservedRegions: [verticalFold] }), target: 12 };

    expect(Option.getOrNull(decodeMetrics(event))?.reservedRegions).toEqual([verticalFold]);
    expect(Option.isNone(decodeMetrics({ ...event, horizontalSizeClass: "wide" }))).toBe(true);
    expect(Option.isNone(decodeMetrics(null))).toBe(true);
  });
});

describe("devReport", () => {
  test("unfolded splits the window into two halves side by side", () => {
    const dev = devReport("unfolded", wide);

    expect(postureOf(dev.metrics, dev.hinge)).toEqual({
      kind: "unfolded",
      first: { x: 0, y: 0, width: 476, height: 669 },
      second: { x: 476, y: 0, width: 475, height: 669 },
      division: { x: 476, y: 0, width: 0, height: 669 },
    });
  });

  test("half-folded splits it into a top and a bottom half", () => {
    const dev = devReport("halfFolded", tall);

    expect(postureOf(dev.metrics, dev.hinge).kind).toBe("halfFolded");
  });
});

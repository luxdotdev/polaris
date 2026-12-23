import { describe, expect, test } from "bun:test";
import { dragged, dropIndex, dropLine, placeBefore, withMoved } from "./barMoves.ts";

/** Order after moving `moved` to `to` among `visible`; lower-case items are off screen. */
const moved = (order: string, item: string, to: number) => {
  const all = order.split("");
  const visible = all.filter((c) => c === c.toUpperCase());
  const before = placeBefore({ order: all, visible, moved: item, to });

  return before === undefined ? order : withMoved(all, item, before).join("");
};

describe("moving past the visible neighbours", () => {
  test.each([
    ["one to the right", "ABC", "A", 1, "BAC"],
    ["to the end", "ABC", "A", 2, "BCA"],
    ["to the front", "ABC", "C", 0, "CAB"],
    ["nowhere", "ABC", "B", 1, "ABC"],
    // One off screen never makes a step look like it did nothing.
    ["right over one off screen", "AxBC", "A", 1, "xBAC"],
    ["left over one off screen", "AxBC", "B", 0, "BAxC"],
    ["to the end, before a last one off screen", "ABx", "A", 1, "BAx"],
  ] as const)("%s", (_, order, item, to, expected) => {
    expect(moved(order, item, to)).toBe(expected);
  });

  test("an item or neighbour removed during the drag leaves the order alone", () => {
    const visible = ["A", "B", "C"];

    expect(placeBefore({ order: ["B", "C"], visible, moved: "A", to: 2 })).toBeUndefined();
    expect(placeBefore({ order: ["A", "B"], visible, moved: "A", to: 2 })).toBeUndefined();
  });
});

describe("where a drag drops", () => {
  const others = [
    { start: 0, end: 100 },
    { start: 204, end: 244 },
  ];

  /** Between the two, and wider than the last. */
  const home = { start: 104, end: 200 };

  const drop = (by: number) => dropIndex(others, home, dragged(others, home, by));

  test("past each one whose middle its leading edge crossed", () => {
    expect([-60, -50, 0, 20, 30].map(drop)).toEqual([0, 1, 1, 1, 2]);
  });

  test("never leaves its group, and still reaches both ends", () => {
    expect(dragged(others, home, 900)).toEqual({ start: 148, end: 244 });
    expect(dragged(others, home, -900)).toEqual({ start: 0, end: 96 });
    expect([drop(-900), drop(900)]).toEqual([0, 2]);
  });

  test("the line sits in the gap it would open", () => {
    expect(dropLine(others, 0)).toBe(-2);
    expect(dropLine(others, 1)).toBe(152);
    expect(dropLine(others, 2)).toBe(246);
  });
});

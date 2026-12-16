import { describe, expect, test } from "bun:test";
import { rowAnchor } from "./anchor.ts";

/**
 * A list that checks scrollToIndex as React Native 0.88's VirtualizedList does (an invariant
 * that throws before onScrollToIndexFailed), and frames that run when the test says.
 */
const harness = (initialCount: number) => {
  const scrolled: number[] = [];
  const list = { count: initialCount, scrolled };
  const frames = new Map<number, () => void>();
  let nextFrame = 0;

  const anchor = rowAnchor(
    {
      scrollTo: (index) => {
        if (index < 0 || list.count < 1 || index >= list.count) {
          throw new Error(`scrollToIndex out of range: requested index ${index}`);
        }

        list.scrolled.push(index);
      },
      frame: (run) => {
        const id = nextFrame++;
        frames.set(id, run);

        return () => frames.delete(id);
      },
    },
    initialCount
  );

  const flush = () => {
    const due = [...frames.values()];
    frames.clear();

    for (const run of due) run();
  };

  const setRows = (count: number) => {
    list.count = count;
    anchor.rows(count);
  };

  return { anchor, list, flush, setRows };
};

const viewable = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("rowAnchor", () => {
  test("an empty viewability report keeps the last row, and a width change scrolls back to it", () => {
    const { anchor, list, flush } = harness(200);
    anchor.seen(viewable(120, 135));
    anchor.seen([]);
    anchor.resize();
    flush();

    expect(list.scrolled).toEqual([120]);
    expect(anchor.top()).toBe(120);
  });

  test("rows shrinking under a pending restore drop it instead of scrolling past the end", () => {
    const { anchor, list, flush, setRows } = harness(200);
    anchor.seen(viewable(120, 135));
    anchor.seen([]);
    anchor.resize();
    setRows(40);

    expect(flush).not.toThrow();
    expect(list.scrolled).toEqual([]);
  });

  test("after the rows shrink, a width change scrolls to the last row that is left", () => {
    const { anchor, list, flush, setRows } = harness(200);
    anchor.seen(viewable(120, 135));
    anchor.seen([]);
    setRows(40);
    anchor.resize();
    flush();

    expect(list.scrolled).toEqual([39]);
  });

  test("with no rows left, or at the top, a width change doesn't scroll", () => {
    const empty = harness(200);
    empty.anchor.seen(viewable(50, 60));
    empty.setRows(0);
    empty.anchor.resize();
    empty.flush();

    const atTop = harness(200);
    atTop.anchor.seen(viewable(0, 12));
    atTop.anchor.resize();
    atTop.flush();

    expect([...empty.list.scrolled, ...atTop.list.scrolled]).toEqual([]);
  });

  test("a second width change before the frame restores once", () => {
    const { anchor, list, flush } = harness(200);
    anchor.seen(viewable(80, 90));
    anchor.resize();
    anchor.resize();
    flush();

    expect(list.scrolled).toEqual([80]);
  });
});

import { describe, expect, test } from "bun:test";
import { rowAnchor } from "./anchor.ts";

const queue = () => {
  const work = new Set<() => void>();

  const schedule = (run: () => void) => {
    work.add(run);

    return () => work.delete(run);
  };

  // Once dequeued, even a cancelled callback can run.
  const take = () => {
    const due = [...work];
    work.clear();

    return () => {
      for (const run of due) run();
    };
  };

  return { schedule, take, flush: () => take()(), size: () => work.size };
};

const harness = (initialCount: number, measured = initialCount - 1) => {
  const scrolled: number[] = [];
  const offsets: number[] = [];
  const frames = queue();
  const retries = queue();

  const list = {
    props: { data: { length: initialCount } },
    measured,
    scrolled,
    offsets,
    scrollToIndex: ({ index }: { index: number }) => {
      // RN 0.88 checks bounds before reporting a missing measurement, synchronously.
      if (index < 0 || index >= list.props.data.length) {
        throw new Error(`scrollToIndex out of range: requested index ${index}`);
      }

      if (index > list.measured) anchor.failed({ index, averageItemLength: 20 });
      else scrolled.push(index);
    },
    scrollToOffset: ({ offset }: { offset: number }) => offsets.push(offset),
  };

  const anchor = rowAnchor({ current: list }, { frame: frames.schedule, retry: retries.schedule });

  const setRows = (count: number) => {
    list.props.data = { length: count };
    anchor.rows(count);
  };

  return { anchor, list, flush: frames.flush, frames, retries, setRows };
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
    anchor.step([0, 100, 160], 1);
    expect(list.scrolled).toEqual([120, 160]);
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

  test("a reflow report before the frame doesn't move the requested anchor", () => {
    const { anchor, list, flush } = harness(100);
    anchor.seen([60]);
    anchor.resize();
    anchor.seen([40]);
    flush();

    expect(list.scrolled).toEqual([60]);
  });

  test("a hunk retry after an empty report and fewer rows can't scroll past the end", () => {
    const { anchor, list, retries, setRows } = harness(135, 40);
    anchor.step([0, 133], 1);
    expect(list.offsets).toEqual([2660]);
    const retry = retries.take();
    anchor.seen([]);
    setRows(133);

    expect(retry).not.toThrow();
    expect(list.scrolled).toEqual([]);
  });

  test("a newer hunk step supersedes an unmeasured jump even after its retry dequeues", () => {
    const { anchor, list, retries } = harness(100, 30);
    anchor.seen([20]);
    anchor.step([10, 80], 1);
    const retry = retries.take();
    anchor.step([10, 80], -1);
    list.measured = 99;
    retry();

    expect(list.scrolled).toEqual([10]);
  });

  test("a hunk step supersedes a pending restore and a resize supersedes its retry", () => {
    const { anchor, list, frames, retries } = harness(100, 30);
    anchor.seen([20]);
    anchor.resize();
    const restore = frames.take();
    anchor.step([0, 80], 1);
    restore();
    anchor.seen([25]);
    anchor.resize();
    list.measured = 99;
    retries.flush();
    frames.flush();

    expect(list.scrolled).toEqual([25]);
  });

  test("unmount cancels a pending measurement retry", () => {
    const { anchor, list, retries } = harness(100, 30);
    anchor.step([0, 80], 1);
    expect(retries.size()).toBe(1);
    anchor.dispose();
    list.measured = 99;
    expect(retries.size()).toBe(0);
    retries.flush();

    expect(list.scrolled).toEqual([]);
  });

  test("replacing rows invalidates a queued retry even with the same number of rows", () => {
    const { anchor, list, retries, setRows } = harness(100, 30);
    anchor.step([0, 80], 1);
    const retry = retries.take();
    setRows(100);
    list.measured = 99;
    retry();

    expect(list.scrolled).toEqual([]);
  });

  test("the retry checks the list's current bounds even before a row replacement is reported", () => {
    const { anchor, list, retries } = harness(100, 30);
    anchor.step([0, 80], 1);
    list.props.data = { length: 80 };

    expect(retries.flush).not.toThrow();
    expect(list.scrolled).toEqual([]);
  });

  test("a restore that stays unmeasured stops at the estimate instead of retrying forever", () => {
    const { anchor, list, frames, retries } = harness(100, 30);
    anchor.seen([80]);
    anchor.resize();
    frames.flush();
    retries.flush();

    expect(list.offsets).toEqual([1600]);
    expect(retries.size()).toBe(0);
  });

  test("an unmeasured hunk lands on its header once measured", () => {
    const { anchor, list, retries } = harness(100, 30);
    anchor.step([0, 80], 1);
    list.measured = 99;
    retries.flush();

    expect(list.scrolled).toEqual([80]);
  });
});

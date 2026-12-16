/** The file pager and each file's rows share one bounds check against the mounted list. */
interface ScrollList {
  readonly props: { readonly data: { readonly length: number } | null | undefined };
  scrollToIndex(options: { index: number; animated: boolean }): void;
  scrollToOffset(options: { offset: number; animated: boolean }): void;
}

const isRow = (index: number | null | undefined): index is number =>
  index !== null && index !== undefined && Number.isInteger(index) && index >= 0;

/** RN checks bounds before it calls onScrollToIndexFailed. Read the data at execution time. */
export const scrollDiff = (
  list: ScrollList | null,
  index: number,
  target: { animated: boolean } | { offset: number }
) => {
  if (!list || !isRow(index) || index >= (list.props.data?.length ?? 0)) return;

  if ("offset" in target) {
    const { offset } = target;

    if (Number.isFinite(offset) && offset >= 0) list.scrollToOffset({ offset, animated: false });
  } else {
    list.scrollToIndex({ index, animated: target.animated });
  }
};

type Schedule = (run: () => void) => () => void;

interface Clock {
  readonly frame: Schedule;
  readonly retry: Schedule;
}

const clock: Clock = {
  frame: (run) => {
    const frame = requestAnimationFrame(run);

    return () => cancelAnimationFrame(frame);
  },
  retry: (run) => {
    const timer = setTimeout(run, 50);

    return () => clearTimeout(timer);
  },
};

/** The hunk header after (or before) the first row in view, if there is one. */
const nextHunk = (
  starts: ReadonlyArray<number>,
  top: number,
  direction: 1 | -1
): number | undefined =>
  direction === 1 ? starts.find((s) => s > top) : [...starts].reverse().find((s) => s < top);

export interface RowAnchor {
  /** A viewability report. An empty one (mid-scroll, before measurement) keeps the last anchor. */
  readonly seen: (indexes: ReadonlyArray<number | null | undefined>) => void;
  /** Invalidate jumps even when the replacement has the same number of rows. */
  readonly rows: (count: number) => void;
  readonly resize: () => void;
  readonly step: (starts: ReadonlyArray<number>, direction: 1 | -1) => void;
  readonly failed: (info: { index: number; averageItemLength: number }) => void;
  readonly dispose: () => void;
}

interface Jump {
  readonly index: number;
  readonly animated: boolean;
  readonly generation: number;
}

export const rowAnchor = (
  list: { readonly current: ScrollList | null },
  host: Clock = clock
): RowAnchor => {
  let top = 0;
  let generation = 0;
  let pending: (() => void) | undefined;
  let attempting: Jump | undefined;

  const invalidate = () => {
    generation++;
    pending?.();
    pending = undefined;
  };

  const run = (jump: Jump, retry = false) => {
    if (jump.generation !== generation) return;
    pending = undefined;
    // RN reports missing measurements synchronously. Retry once, then keep the estimated offset.
    attempting = retry ? undefined : jump;
    scrollDiff(list.current, jump.index, { animated: jump.animated });
    attempting = undefined;
  };

  const request = (index: number | undefined, kind: "step" | "restore") => {
    invalidate();

    if (index === undefined) return;

    const jump = { index, animated: kind === "step", generation };

    if (kind === "restore") pending = host.frame(() => run(jump));
    else run(jump);
  };

  return {
    seen: (indexes) => {
      const rows = indexes.filter(isRow);

      if (rows.length > 0) top = Math.min(...rows);
    },
    rows: (next) => {
      invalidate();
      top = Math.min(top, Math.max(next - 1, 0));
    },
    resize: () => request(top > 0 ? top : undefined, "restore"),
    step: (starts, direction) => request(nextHunk(starts, top, direction), "step"),
    failed: ({ index, averageItemLength }) => {
      const jump = attempting;

      if (!jump || jump.index !== index || jump.generation !== generation) return;

      scrollDiff(list.current, index, { offset: index * averageItemLength });
      pending = host.retry(() => run(jump, true));
    },
    dispose: invalidate,
  };
};

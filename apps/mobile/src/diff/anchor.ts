/**
 * The first row in view of a diff page: read by hunk steps and scrolled back to after a width
 * change, where wrapped lines change height and the old offset would land elsewhere.
 */

/** What the anchor drives: the list's scroll, and a frame to wait for the rows to reflow. */
export interface AnchorHost {
  readonly scrollTo: (index: number) => void;
  /** Runs `run` on the next frame; returns its cancel. */
  readonly frame: (run: () => void) => () => void;
}

export interface RowAnchor {
  /** The first row in view; 0 before any report. */
  readonly top: () => number;
  /** A viewability report. An empty one (mid-scroll, before measurement) keeps the last anchor. */
  readonly seen: (indexes: ReadonlyArray<number | null | undefined>) => void;
  /** The rows changed: drops a pending restore and keeps the anchor inside the new rows. */
  readonly rows: (count: number) => void;
  /** The width changed: scrolls back to the anchor on the next frame, if it is still a row. */
  readonly resize: () => void;
  /** Drops a pending restore. */
  readonly dispose: () => void;
}

const isRow = (index: number | null | undefined): index is number =>
  index !== null && index !== undefined && Number.isInteger(index) && index >= 0;

export const rowAnchor = (host: AnchorHost, initialCount: number): RowAnchor => {
  let top = 0;
  let count = initialCount;
  let pending: (() => void) | undefined;

  const dispose = () => {
    pending?.();
    pending = undefined;
  };

  return {
    top: () => top,
    seen: (indexes) => {
      const rows = indexes.filter(isRow);

      if (rows.length > 0) top = Math.min(...rows);
    },
    rows: (next) => {
      dispose();
      count = next;
      top = Math.min(top, Math.max(next - 1, 0));
    },
    resize: () => {
      dispose();
      pending = host.frame(() => {
        pending = undefined;

        if (top > 0 && top < count) host.scrollTo(top);
      });
    },
    dispose,
  };
};

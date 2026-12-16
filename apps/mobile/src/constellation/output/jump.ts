/**
 * Scrolling the tab to a Task's row (the Needs you chip). The target is a Task id, never an index:
 * each try re-resolves it against the rows the list has now, so a fold between tries can't send
 * an index past the end (VirtualizedList's scrollToIndex throws on one). Retries are bounded.
 */
import { type OutputRow, rowIndexOf } from "./model.ts";

/** The part of a FlatList a jump drives. */
export interface ScrollList {
  readonly scrollToIndex: (params: {
    readonly index: number;
    readonly viewPosition: number;
    readonly animated?: boolean;
  }) => void;
  readonly scrollToOffset: (params: {
    readonly offset: number;
    readonly animated?: boolean;
  }) => void;
}

export interface Timers<Handle> {
  readonly set: (run: () => void, ms: number) => Handle;
  readonly clear: (timer: Handle) => void;
}

export const JUMP_TRIES = 4;

export const JUMP_RETRY_MS = 50;

export interface Jumper {
  /** Scrolls to a Task's row now, or once a reveal has unfolded it. */
  readonly jump: (taskId: string) => void;
  /** The list's rows changed: a jump waiting on its row lands, a stale retry re-resolves. */
  readonly rowsChanged: () => void;
  /** The list couldn't place the row yet (onScrollToIndexFailed). */
  readonly failed: (info: { readonly averageItemLength: number; readonly index: number }) => void;
  readonly cancel: () => void;
}

export const realTimers: Timers<ReturnType<typeof setTimeout>> = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer),
};

/** `list` and `rows` are read at each try: the list's ref and the rows it was last given. */
export const createJumper = <Handle>(
  list: { readonly current: ScrollList | null },
  rows: { readonly current: ReadonlyArray<OutputRow> },
  timers: Timers<Handle>
): Jumper => {
  let waiting: string | null = null;
  let target: { readonly taskId: string; tries: number } | null = null;
  let timer: Handle | null = null;

  const stop = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
  };

  /** The row's index in the rows the list has now, or -1. */
  const indexOf = (taskId: string) => rowIndexOf(rows.current, taskId);

  const scroll = (taskId: string): boolean => {
    const at = indexOf(taskId);

    if (at < 0) return false;
    list.current?.scrollToIndex({ index: at, viewPosition: 0.3, animated: true });

    return true;
  };

  return {
    jump: (taskId) => {
      stop();
      target = { taskId, tries: 0 };
      waiting = scroll(taskId) ? null : taskId;
    },
    rowsChanged: () => {
      if (waiting === null || indexOf(waiting) < 0) return;
      const taskId = waiting;

      waiting = null;
      scroll(taskId);
    },
    failed: (info) => {
      stop();

      if (target === null || target.tries >= JUMP_TRIES) {
        target = null;

        return;
      }

      const at = indexOf(target.taskId);

      if (at < 0) return;
      target.tries += 1;
      list.current?.scrollToOffset({ offset: info.averageItemLength * at, animated: false });
      const { taskId } = target;

      timer = timers.set(() => {
        timer = null;
        scroll(taskId);
      }, JUMP_RETRY_MS);
    },
    cancel: () => {
      stop();
      waiting = null;
      target = null;
    },
  };
};

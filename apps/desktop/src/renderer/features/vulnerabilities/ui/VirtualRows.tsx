/**
 * A virtualised list for Vulnerabilities and Sweeps: only the rows in view (and a few either side)
 * are mounted, so thousands of imported records cost what a screenful does. Up and Down move the
 * selection through the selectable rows, mounted or not, and keep the selected one in view.
 */
import { defaultRangeExtractor, type Range, useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

/** The first paint, before the list is measured (and in tests, where nothing is). */
const INITIAL_RECT = { width: 480, height: 800 };

export interface VirtualRowsProps<R, Id extends string> {
  readonly rows: ReadonlyArray<R>;
  readonly keyOf: (row: R) => string;
  /** The id a row selects, or null for a heading or a note. */
  readonly idOf: (row: R) => Id | null;
  readonly estimate: (row: R) => number;
  readonly render: (row: R) => ReactNode;
  readonly openId: Id | null;
  readonly onOpen: (id: Id) => void;
  readonly label: string;
  readonly testId: string;
}

const step = <R, Id extends string>(
  rows: ReadonlyArray<R>,
  idOf: (row: R) => Id | null,
  from: number,
  by: 1 | -1
): number | null => {
  for (let i = from + by; i >= 0 && i < rows.length; i += by) {
    const row = rows[i];

    if (row !== undefined && idOf(row) !== null) return i;
  }

  return null;
};

export const VirtualRows = <R, Id extends string>({
  rows,
  keyOf,
  idOf,
  estimate,
  render,
  openId,
  onOpen,
  label,
  testId,
}: VirtualRowsProps<R, Id>) => {
  const scroller = useRef<HTMLDivElement>(null);
  const selected = rows.findIndex((row) => openId !== null && idOf(row) === openId);
  const [focused, setFocused] = useState<number | null>(null);

  // The selected and focused rows stay mounted when scrolled out, so the focus (and Up and Down
  // with it) never falls out of the list.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const pinned = [selected, focused ?? -1].filter((i) => i >= 0 && i < range.count);

      return [...new Set([...defaultRangeExtractor(range), ...pinned])].toSorted((a, b) => a - b);
    },
    [selected, focused]
  );

  // oxlint-disable-next-line react/incompatible-library -- the Desktop's one list virtualizer, as every long list uses
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => {
      const row = rows[index];

      return row === undefined ? 0 : estimate(row);
    },
    getItemKey: (index) => {
      const row = rows[index];

      return row === undefined ? index : keyOf(row);
    },
    initialRect: INITIAL_RECT,
    overscan: 8,
    rangeExtractor,
  });

  const moved = useRef(false);
  const index = useRef(selected);

  useEffect(() => {
    index.current = selected;
  }, [selected]);

  // A new selection scrolls into view (a feed update doesn't); after an arrow key it takes focus.
  useEffect(() => {
    const at = index.current;

    if (at < 0) return;
    virtualizer.scrollToIndex(at, { align: "auto" });

    if (!moved.current) return;
    moved.current = false;

    const frame = requestAnimationFrame(() => {
      const items = scroller.current?.querySelectorAll<HTMLElement>("[data-index]") ?? [];
      const item = [...items].find((el) => el.dataset["index"] === String(at));

      (item?.querySelector<HTMLElement>("button") ?? scroller.current)?.focus();
    });

    return () => cancelAnimationFrame(frame);
  }, [openId, virtualizer]);

  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);

  useEffect(() => {
    onKey.current = (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const next = step(rows, idOf, selected, event.key === "ArrowDown" ? 1 : -1);
      const row = next === null ? undefined : rows[next];
      const id = row === undefined ? null : idOf(row);

      if (id === null) return;
      event.preventDefault();
      moved.current = true;
      onOpen(id);
    };
  });

  // Up and Down reach the list from any row in it (the rows are its buttons); the row holding
  // the focus is pinned while it does.
  useEffect(() => {
    const list = scroller.current;
    const handle = (event: KeyboardEvent) => onKey.current(event);

    const focus = (event: FocusEvent) => {
      const item = event.target instanceof Element ? event.target.closest("[data-index]") : null;
      const at = item instanceof HTMLElement ? Number(item.dataset["index"]) : Number.NaN;

      setFocused(Number.isInteger(at) ? at : null);
    };

    const blur = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node && list?.contains(event.relatedTarget)))
        setFocused(null);
    };

    list?.addEventListener("keydown", handle);
    list?.addEventListener("focusin", focus);
    list?.addEventListener("focusout", blur);

    return () => {
      list?.removeEventListener("keydown", handle);
      list?.removeEventListener("focusin", focus);
      list?.removeEventListener("focusout", blur);
    };
  }, []);

  return (
    <div
      ref={scroller}
      role="list"
      aria-label={label}
      data-testid={testId}
      tabIndex={-1}
      className="min-h-0 flex-1 overflow-y-auto p-1.5 outline-none"
    >
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];

          return row === undefined ? null : (
            <div
              key={item.key}
              role="listitem"
              data-index={item.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 left-0 w-full pb-0.5"
              style={{ transform: `translateY(${item.start}px)` }}
            >
              {render(row)}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/**
 * A Task's Logbook rows, only those in view mounted (ENG-1031). Each Attempt keeps a real box of
 * its full height with its boundary in it, so the boundary sticks while its entries scroll under.
 */
import { defaultRangeExtractor, type Range, useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { Facts } from "../../model/facts.ts";
import { type EntryData, entryCaption, type LogbookLog, type LogRow } from "../../model/logbook.ts";
import { Boundary, checksOf, EntryRow } from "./entries.tsx";

/** Before layout (and in tests) the log assumes a pane this size. */
const FIRST_RECT = { width: 720, height: 640 };

const LINE = 18;

const CHARS_PER_LINE = 80;

/** A row's height before it is measured, from its text's length. */
const estimate = (row: LogRow | undefined): number => {
  if (row === undefined || row.kind === "boundary") return 30;

  return 8 + LINE * Math.max(1, Math.ceil(row.entry.text.length / CHARS_PER_LINE));
};

/** This close to the end, new entries keep the log at its end. */
const AT_END = 24;

/** One Attempt's rows, as indexes: its boundary, then up to (not including) `end`. */
interface Stretch {
  readonly boundary: number;
  readonly end: number;
}

const stretchesOf = (rows: ReadonlyArray<LogRow>): ReadonlyArray<Stretch> => {
  const starts = rows.flatMap((row, n) => (row.kind === "boundary" ? [n] : []));

  return starts.map((boundary, n) => ({ boundary, end: starts[n + 1] ?? rows.length }));
};

/** The log opens at its end and stays there as entries land, unless the reader scrolled up. */
const useLog = (rows: ReadonlyArray<LogRow>, stretches: ReadonlyArray<Stretch>) => {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const opened = useRef<string | null>(null);

  // Every boundary stays mounted: the one above the view is the one that sticks.
  const rangeExtractor = useCallback(
    (range: Range) =>
      [...new Set([...stretches.map((s) => s.boundary), ...defaultRangeExtractor(range)])].toSorted(
        (a, b) => a - b
      ),
    [stretches]
  );

  // oxlint-disable-next-line react/incompatible-library -- the Desktop's one list virtualizer, as every long list uses
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => ref.current,
    estimateSize: (index) => estimate(rows[index]),
    getItemKey: (index) => rows[index]?.key ?? index,
    initialRect: FIRST_RECT,
    initialOffset: Number.MAX_SAFE_INTEGER,
    overscan: 8,
    paddingStart: 6,
    paddingEnd: 6,
    anchorTo: "end",
    scrollEndThreshold: AT_END,
    rangeExtractor,
  });

  const newest = rows.at(-1)?.key;

  useLayoutEffect(() => {
    if (pinned.current) virtualizer.scrollToEnd();
  }, [newest, virtualizer]);

  // An Attempt opened from its stuck boundary shows from its first entry, not its last.
  useLayoutEffect(() => {
    const at = rows.findIndex((row) => row.key === opened.current);
    const start = virtualizer.measurementsCache[at]?.start;

    opened.current = null;

    if (start !== undefined && start < (virtualizer.scrollOffset ?? 0))
      virtualizer.scrollToIndex(at, { align: "start" });
  }, [rows, virtualizer]);

  return {
    ref,
    virtualizer,
    onScroll: () => {
      const el = ref.current;

      if (el !== null) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END;
    },
    /** The reader opened this Attempt: they are reading there, not at the end. */
    reading: (attemptId: string) => {
      pinned.current = false;
      opened.current = attemptId;
    },
  };
};

export const LogRows = ({
  label,
  rows,
  log,
  facts,
  onOpen,
}: {
  readonly label: string;
  readonly rows: ReadonlyArray<LogRow>;
  readonly log: LogbookLog;
  readonly facts: Facts;
  readonly onOpen: (attemptId: string) => void;
}) => {
  const stretches = useMemo(() => stretchesOf(rows), [rows]);
  const { ref, virtualizer, onScroll, reading } = useLog(rows, stretches);
  const items = virtualizer.getVirtualItems();

  const line = (entry: EntryData, last: boolean) => (
    <EntryRow
      entry={entry}
      caption={entryCaption(entry, log)}
      checks={checksOf(entry, facts)}
      last={last}
    />
  );

  /** The mounted entries from `from` up to `to`, placed from the top of a box at `top`. */
  const entries = (from: number, to: number, top: number): ReactNode =>
    items.map((item) => {
      const row = rows[item.index];

      return item.index < from || item.index >= to || row?.kind !== "entry" ? null : (
        <div
          key={item.key}
          ref={virtualizer.measureElement}
          data-index={item.index}
          className="absolute top-0 left-0 w-full"
          style={{ transform: `translateY(${item.start - top}px)` }}
        >
          {line(row.entry, row.last)}
        </div>
      );
    });

  return (
    <div
      ref={ref}
      onScroll={onScroll}
      role="log"
      aria-label={label}
      className="pr-panel pl-gap flex min-h-0 grow flex-col overflow-y-auto overscroll-contain [overflow-anchor:none]"
      data-testid="logbook-entries"
    >
      <div className="grow" />
      <div className="relative w-full shrink-0" style={{ height: virtualizer.getTotalSize() }}>
        {entries(0, stretches[0]?.boundary ?? rows.length, 0)}
        {stretches.map(({ boundary, end }) => {
          const row = rows[boundary];
          const first = items.find((item) => item.index === boundary);
          const last = virtualizer.measurementsCache[end - 1];

          if (row?.kind !== "boundary" || first === undefined || last === undefined) return null;

          return (
            <section
              key={row.key}
              aria-label={`Attempt ${row.attempt.number}`}
              className="absolute left-0 w-full"
              style={{ top: first.start, height: last.end - first.start }}
            >
              <div
                ref={virtualizer.measureElement}
                data-index={boundary}
                className="sticky top-0 z-10"
              >
                <Boundary
                  attempt={row.attempt}
                  current={row.current}
                  hidden={row.hidden}
                  onShow={() => {
                    reading(row.key);
                    onOpen(row.key);
                  }}
                />
              </div>
              {entries(boundary + 1, end, first.start)}
            </section>
          );
        })}
      </div>
    </div>
  );
};

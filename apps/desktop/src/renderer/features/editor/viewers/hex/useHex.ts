import { useEffect, useMemo, useRef, useState } from "react";
import type { BinaryFile } from "../index.ts";
import { chunkRange, ROW_BYTES, scrollGeometry } from "./model.ts";
import { ChunkReader } from "./reader.ts";

export function useHex(file: BinaryFile) {
  const viewport = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ height: 400, rowHeight: 28 });
  const [first, setFirst] = useState(0);
  const [, refresh] = useState(0);
  const reader = useMemo(() => new ChunkReader(file, () => refresh((value) => value + 1)), [file]);
  const [scrollTop, setScrollTop] = useState(0);
  const geometry = scrollGeometry(file.size, dimensions.height, dimensions.rowHeight);
  const start = Math.max(0, first - 4);
  const end = Math.min(geometry.rows, first + geometry.visible + 5);
  const desiredScroll = useRef<number | null>(null);

  useEffect(() => {
    reader.activate();

    return () => reader.dispose();
  }, [reader]);
  useEffect(() => {
    reader?.window(chunkRange(start * ROW_BYTES, end * ROW_BYTES, file.size));
  }, [reader, start, end, file.size]);
  useEffect(() => {
    const element = viewport.current;
    const row = probe.current;

    if (!element || !row) return;

    const observer = new ResizeObserver(() =>
      setDimensions({ height: element.clientHeight, rowHeight: row.getBoundingClientRect().height })
    );

    observer.observe(element);
    observer.observe(row);

    return () => observer.disconnect();
  }, []);

  const move = (row: number) => {
    const next = Math.max(0, Math.min(geometry.last, row));
    const top = geometry.last ? (next / geometry.last) * (geometry.extent - dimensions.height) : 0;
    desiredScroll.current = top;

    if (viewport.current) viewport.current.scrollTop = top;
    setScrollTop(viewport.current?.scrollTop ?? top);
    setFirst(next);
  };

  // Preserve normal wheel precision even when the thumb covers billions of rows.
  useEffect(() => {
    const element = viewport.current;

    if (!element) return;

    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))
        return;
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY : event.deltaY / dimensions.rowHeight;
      move(first + Math.sign(delta) * Math.max(1, Math.round(Math.abs(delta))));
    };

    element.addEventListener("wheel", wheel, { passive: false });

    return () => element.removeEventListener("wheel", wheel);
  });

  const onScroll = () => {
    const top = viewport.current?.scrollTop ?? 0;

    if (desiredScroll.current !== null && Math.abs(top - desiredScroll.current) < 1) return;
    desiredScroll.current = null;
    setScrollTop(top);
    const range = geometry.extent - dimensions.height;
    setFirst(range > 0 ? Math.min(geometry.last, Math.round((top / range) * geometry.last)) : 0);
  };

  const reveal = (offset: number) => {
    const row = Math.floor(offset / ROW_BYTES);

    if (row < first || row >= first + geometry.visible) move(row);
  };

  return {
    viewport,
    probe,
    reader,
    first,
    scrollTop,
    start,
    end,
    geometry,
    rowHeight: dimensions.rowHeight,
    onScroll,
    reveal,
  };
}

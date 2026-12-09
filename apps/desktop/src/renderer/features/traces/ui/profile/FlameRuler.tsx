/**
 * The flame chart's ruler (Paper P1): times across the shown window, so a point on the chart
 * reads as a time on the recording. The minimap's axis reads the whole recording instead.
 */
import { useEffect, useRef, useState } from "react";
import type { FlameWindow } from "../../model/profile/flame.ts";
import { rulerTicks } from "../../model/profile/range.ts";

/** The ruler's height above the main area's flame chart. */
export const RULER = 18;

export const FlameRuler = ({
  window,
  total,
}: {
  readonly window: FlameWindow;
  readonly total: number;
}) => {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = box.current;

    if (element === null) return undefined;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));

    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={box}
      className="relative shrink-0 overflow-hidden"
      style={{ height: RULER }}
      aria-hidden
      data-testid="flame-ruler"
    >
      {rulerTicks(window, total, width).map((tick) => (
        <span
          key={tick.x}
          className="border-hairline text-text-faint absolute top-0 h-4 border-l pl-1 font-mono text-[10px] leading-3 whitespace-pre"
          style={{ left: tick.x }}
        >
          {tick.label}
        </span>
      ))}
    </div>
  );
};

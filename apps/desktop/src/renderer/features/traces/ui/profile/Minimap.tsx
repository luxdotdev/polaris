/**
 * The minimap scrubber (DESIGN.md, Traces → Profile, "Profile layout and scrubber"; Paper P1–P3):
 * the whole recording's bands on a canvas, the selected range as a window between two handles,
 * dimmed outside, and a time axis under it. Drag a handle or the window; a press outside moves the
 * window there. Tab walks left handle → window → right handle; arrows, Home, End and 0 move them.
 */
import { cn } from "@polaris/ui";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import type { FlameWindow } from "../../model/profile/flame.ts";
import type { MinimapBands } from "../../model/profile/minimap.ts";
import type { MsRange } from "../../model/profile/overlap.ts";
import {
  axisTicks,
  type Grip,
  moved,
  scrubKey,
  timeLabel,
  windowLabel,
  windowPx,
} from "../../model/profile/range.ts";
import type { Palette } from "./flameDraw.ts";
import { drawMinimap } from "./minimapDraw.ts";

export interface MinimapProps {
  readonly bands: MinimapBands;
  readonly palette: Palette;
  readonly window: FlameWindow;
  readonly total: number;
  /** The track's height: 64, 56 or 40px by density in the main area, 32px docked. */
  readonly height: number;
  /** 10px handles in the main area, 8px docked. */
  readonly handle: number;
  /** The stretch the open trace shares, drawn as a bar above the track (docked). */
  readonly mark: MsRange | null;
  readonly onWindow: (window: FlameWindow) => void;
}

type Drag = { readonly grip: Grip; readonly x: number; readonly start: FlameWindow };

const LABELS: Record<Grip, string> = {
  start: "Range start",
  window: "Range",
  end: "Range end",
};

/** The track's width, kept current as the panel resizes. */
const useWidth = (track: React.RefObject<HTMLDivElement | null>) => {
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = track.current;

    if (element === null) return undefined;
    // A ResizeObserver reports the first size as soon as it observes.
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));

    observer.observe(element);

    return () => observer.disconnect();
  }, [track]);

  return width;
};

/** Repaints the bands when they, the palette or the size change; never while scrubbing. */
const useBands = (
  canvas: React.RefObject<HTMLCanvasElement | null>,
  bands: MinimapBands,
  palette: Palette,
  width: number,
  height: number
) => {
  useEffect(() => {
    const element = canvas.current;

    if (element === null) return undefined;
    const frame = requestAnimationFrame(() => drawMinimap(element, palette, bands));

    return () => cancelAnimationFrame(frame);
  }, [canvas, bands, palette, width, height]);
};

const gripOf = (target: EventTarget | null): Grip | null => {
  const grip = target instanceof Element ? target.closest("[data-grip]") : null;
  const value = grip?.getAttribute("data-grip");

  return value === "start" || value === "window" || value === "end" ? value : null;
};

/** A handle: `text-strong` with a grip in the ground colour, rounded on its outer side. */
const Handle = ({
  grip,
  x,
  width,
  props,
  onKey,
}: {
  readonly grip: "start" | "end";
  readonly x: number;
  readonly width: number;
  readonly props: MinimapProps;
  readonly onKey: (event: KeyboardEvent<HTMLDivElement>, grip: Grip) => void;
}) => {
  const at = grip === "start" ? props.window.from : props.window.to;

  return (
    <div
      role="slider"
      tabIndex={0}
      data-grip={grip}
      data-testid={`minimap-${grip}`}
      aria-label={LABELS[grip]}
      aria-valuemin={0}
      aria-valuemax={props.total}
      aria-valuenow={at}
      aria-valuetext={timeLabel(at, props.total, props.window.to - props.window.from)}
      onKeyDown={(event) => onKey(event, grip)}
      className={cn(
        "bg-text-strong focus-visible:ring-starlight absolute top-0 bottom-0 z-[1] flex cursor-ew-resize items-center justify-center outline-none focus-visible:ring-2",
        grip === "start" ? "rounded-l-control" : "rounded-r-control"
      )}
      style={{ left: x, width }}
    >
      <span className="bg-panel h-3.5 w-0.5 rounded-[1px]" />
    </div>
  );
};

/** The time above a handle while it is focused or dragged: "212.1 s". */
const HandleTime = ({ x, children }: { readonly x: number; readonly children: ReactNode }) => (
  <div
    className="bg-raised-control ring-text-strong/12 rounded-control pointer-events-none absolute -top-[30px] z-10 -translate-x-1/2 px-2 py-[3px] ring-1 ring-inset"
    style={{ left: x }}
    data-testid="minimap-time"
  >
    <span className="text-text-strong font-mono text-[11px] leading-[14px] whitespace-pre">
      {children}
    </span>
  </div>
);

const Axis = ({ total, width }: { readonly total: number; readonly width: number }) => (
  <div className="relative h-3 shrink-0" aria-hidden data-testid="minimap-axis">
    {axisTicks(total, width).map((tick, i, all) => (
      <span
        key={tick.ms}
        className="text-text-faint absolute top-0 font-mono text-[10px] leading-3 whitespace-pre"
        style={
          i === all.length - 1 ? { right: 0 } : { left: (tick.ms / Math.max(total, 1e-9)) * width }
        }
      >
        {tick.label}
      </span>
    ))}
  </div>
);

export const Minimap = (props: MinimapProps) => {
  const { bands, palette, window, total, height, handle, mark, onWindow } = props;
  const track = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState<Grip | null>(null);
  const [focused, setFocused] = useState<Grip | null>(null);
  const width = useWidth(track);

  useBands(canvas, bands, palette, width, height);
  const { left, right } = windowPx(window, total, width);
  const startX = Math.max(0, Math.min(left - handle, width - handle * 2));
  const endX = Math.max(startX + handle, Math.min(right, width - handle));
  const msPerPx = total / Math.max(width, 1);

  const onKey = (event: KeyboardEvent<HTMLDivElement>, grip: Grip) => {
    const next = scrubKey(event.key, event.shiftKey, grip, window, total);

    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    onWindow(next);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    let grip = gripOf(event.target);
    let start = window;

    // A press outside the window moves it there, then drags it.
    if (grip === null) {
      const x = event.clientX - event.currentTarget.getBoundingClientRect().left;

      start = moved(window, "window", x * msPerPx - (window.from + window.to) / 2, total);
      onWindow(start);
      grip = "window";
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { grip, x: event.clientX, start };
    setDragging(grip);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;

    if (current === null) return;
    onWindow(moved(current.start, current.grip, (event.clientX - current.x) * msPerPx, total));
  };

  const onPointerUp = () => {
    drag.current = null;
    setDragging(null);
  };

  const shown = dragging ?? focused;

  return (
    <div
      className="px-panel flex shrink-0 flex-col gap-1"
      data-testid="minimap"
      onFocus={(event) => setFocused(gripOf(event.target))}
      onBlur={() => setFocused(null)}
    >
      {mark === null ? null : (
        <div className="relative h-2 shrink-0" aria-hidden>
          <div
            className="bg-text-strong absolute top-0.5 h-0.5 rounded-[1px]"
            data-testid="minimap-trace-mark"
            style={{
              left: (mark.from / Math.max(total, 1e-9)) * width,
              width: Math.max(2, ((mark.to - mark.from) / Math.max(total, 1e-9)) * width),
            }}
          />
        </div>
      )}
      <div
        ref={track}
        className="bg-well ring-hairline rounded-control relative shrink-0 cursor-default touch-none ring-1 ring-inset"
        style={{ height }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <canvas
          ref={canvas}
          className="rounded-control pointer-events-none absolute inset-0 size-full"
        />
        <div
          className="bg-panel/72 rounded-l-control pointer-events-none absolute inset-y-0 left-0"
          style={{ width: Math.max(0, left) }}
        />
        <div
          className="bg-panel/72 rounded-r-control pointer-events-none absolute inset-y-0 right-0"
          style={{ width: Math.max(0, width - right) }}
        />
        <Handle grip="start" x={startX} width={handle} props={props} onKey={onKey} />
        <div
          role="slider"
          tabIndex={0}
          data-grip="window"
          data-testid="minimap-window"
          aria-label={LABELS.window}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={window.from}
          aria-valuetext={windowLabel(window)}
          onKeyDown={(event) => onKey(event, "window")}
          className="rounded-control ring-text-strong focus-visible:outline-starlight absolute inset-y-0 cursor-grab ring-2 outline-offset-2 ring-inset focus-visible:outline-2"
          style={{ left: startX, width: endX + handle - startX }}
        />
        <Handle grip="end" x={endX} width={handle} props={props} onKey={onKey} />
        {shown === "start" ? (
          <HandleTime x={left}>{timeLabel(window.from, total, window.to - window.from)}</HandleTime>
        ) : null}
        {shown === "end" ? (
          <HandleTime x={right}>{timeLabel(window.to, total, window.to - window.from)}</HandleTime>
        ) : null}
      </div>
      <Axis total={total} width={width} />
    </div>
  );
};

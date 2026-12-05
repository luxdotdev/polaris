"use client";

/**
 * The docs' figures are the app's own instrument cards (DESIGN.md, Menus and popovers): a
 * header, inset wells and a mono footer, in the app's tokens, so a figure reads as Polaris.
 */
import {
  Button,
  cn,
  Dither,
  InstrumentCard,
  type InstrumentSlots,
  PixelFailedIcon,
  PixelHandIcon,
} from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useState } from "react";

export function InstrumentFigure({
  label,
  className,
  ...slots
}: InstrumentSlots & { readonly label: string; readonly className?: string }) {
  return (
    <figure aria-label={label} className={cn("not-prose my-8", className)}>
      <InstrumentCard {...slots} className="w-full max-w-full" />
    </figure>
  );
}

/** A well's padded body with an optional kicker title, as the app's context card sets them. */
export function WellBody({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return <div className={cn("flex flex-col gap-2 px-4 py-3.5", className)}>{children}</div>;
}

export type TaskGlyphKind =
  | "working"
  | "blocked"
  | "review"
  | "needs-you"
  | "accepted"
  | "waiting"
  | "future"
  | "gate"
  | "gate-accepted"
  | "failed";

/** The rail's and the host map's lines, as the app draws them. */
export const RAIL_LINE = "color-mix(in oklab, var(--color-text-strong) 22%, transparent)";

const RING = "box-border rounded-full border-[1.5px]";

const draw: Record<TaskGlyphKind, () => ReactNode> = {
  working: () => <Dither hue="claude" size={10} moving intensity={0.9} />,
  blocked: () => (
    <span className={cn(RING, "border-text-subtle grid size-2.5 place-items-center")}>
      <span className="bg-text-subtle h-[1.5px] w-[5px] rounded-full" />
    </span>
  ),
  review: () => (
    <span className={cn(RING, "border-text-default grid size-2.5 place-items-center")}>
      <span className="bg-text-default size-[3px] rounded-full" />
    </span>
  ),
  "needs-you": () => <PixelHandIcon size={12} className="text-needs-you" />,
  accepted: () => <span className="bg-accepted size-2 rounded-full" />,
  waiting: () => <span className={cn(RING, "border-text-faint size-2")} />,
  future: () => <span className={cn(RING, "border-text-faint size-2 border-dashed")} />,
  gate: () => (
    <span className="border-text-subtle box-border size-2 rounded-[1px] border-[1.5px]" />
  ),
  "gate-accepted": () => <span className="bg-accepted size-2 rounded-[1px]" />,
  failed: () => <PixelFailedIcon size={12} className="text-failed" />,
};

/** A task's state glyph, as the Constellation tab's rail draws it (DESIGN.md, Rail glyphs). */
export function TaskGlyph({
  glyph,
  size = 16,
}: {
  readonly glyph: TaskGlyphKind;
  readonly size?: number;
}) {
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      {draw[glyph]()}
    </span>
  );
}

const BRIGHT: ReadonlyArray<readonly [number, number]> = [
  [2, 7],
  [3, 6],
  [3, 7],
  [3, 8],
  [4, 7],
  [6, 13],
  [7, 12],
  [7, 13],
  [7, 14],
  [8, 13],
  [9, 3],
  [10, 3],
  [11, 1],
  [11, 2],
  [11, 3],
  [11, 4],
  [11, 5],
  [12, 3],
  [13, 3],
  [14, 11],
];

const DIM: ReadonlyArray<readonly [number, number]> = [
  [5, 10],
  [6, 6],
  [8, 4],
  [10, 12],
  [12, 12],
];

/** The Constellation mark: three stars joined by dotted lines, in Starlight. */
export function ConstellationMark({ size = 16 }: { readonly size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="text-starlight shrink-0 [shape-rendering:crispEdges]"

      fill="currentColor"
    >
      {BRIGHT.map(([x, y]) => (
        <rect key={`b${x}.${y}`} x={x} y={y} width={1} height={1} />
      ))}
      {DIM.map(([x, y]) => (
        <rect key={`d${x}.${y}`} x={x} y={y} width={1} height={1} opacity={0.4} />
      ))}
    </svg>
  );
}

/** A row of ticks, filled up to `filled`, like the app's meters; each tick may be a button. */
export function TickMeter({
  count,
  filled,
  label,
  onPick,
  names,
}: {
  readonly count: number;
  readonly filled: number;
  readonly label: string;
  readonly onPick?: (index: number) => void;
  readonly names?: readonly string[];
}) {
  return (
    <div
      role={onPick ? "tablist" : "img"}
      aria-label={label}
      className="flex h-3 items-stretch gap-[3px]"
    >
      {Array.from({ length: count }, (_, i) => {
        const tick = cn(
          "flex-1 rounded-[1px] transition-colors duration-200",
          i < filled ? "bg-text-strong" : "bg-fill-selected"
        );

        return onPick ? (
          <button
            key={i}
            type="button"
            role="tab"
            aria-selected={i === filled - 1}
            aria-label={names?.[i]}
            onClick={() => onPick(i)}
            className={cn(
              tick,
              "hover:bg-text-default focus-visible:outline-starlight focus-visible:outline-2 focus-visible:outline-offset-2"
            )}
          />
        ) : (
          <span key={i} className={tick} />
        );
      })}
    </div>
  );
}

/** A stepper's place: clamped to `count` steps, with ← and → while the figure has focus. */
export function useStepper(count: number) {
  const [index, setIndex] = useState(0);
  const last = count - 1;
  const go = (next: number) => setIndex(Math.max(0, Math.min(last, next)));

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "ArrowRight") go(index + 1);

    if (event.key === "ArrowLeft") go(index - 1);
  };

  return { index, last, go, onKeyDown };
}

/** The footer's Back and Next for a stepper; Next starts again from the last step. */
export function StepButtons({
  index,
  last,
  go,
}: {
  readonly index: number;
  readonly last: number;
  readonly go: (next: number) => void;
}) {
  return (
    <span className="flex gap-1.5">
      <Button size="sm" variant="ghost" disabled={index === 0} onClick={() => go(index - 1)}>
        Back
      </Button>
      <Button size="sm" onClick={() => go(index === last ? 0 : index + 1)}>
        {index === last ? "Start again" : "Next step"}
      </Button>
    </span>
  );
}

/** Tile sets its wash as an inline var() url, which resolves against the page; the site's class wins. */
export const CLAUDE_TILE_WASH = "[&_[data-slot=tile]]:bg-(image:--wash-claude-code)!";

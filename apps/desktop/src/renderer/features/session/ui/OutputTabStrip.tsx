/**
 * Output's tab strip (ENG-1280): its tabs and the pane's trailing controls in one row that
 * scrolls sideways, never wraps or clips, fades at an edge with more past it, and keeps the
 * active tab in view.
 */
import { cn } from "@polaris/ui";
import { type ReactNode, useEffect, useRef } from "react";
import { EDGE_FADE, useEdgeFade } from "../../../shell/edgeFade.ts";

/** The 24px edge fade: a revealed tab sits clear of it. */
const FADE = 24;

/**
 * The strip's scroll that shows the span start..end (in the strip's content) with the fade's
 * clearance, moving as little as it can; `scroll` when it already shows.
 */
export const revealScroll = (span: {
  readonly start: number;
  readonly end: number;
  readonly scroll: number;
  readonly view: number;
}): number => {
  if (span.start - FADE < span.scroll) return Math.max(0, span.start - FADE);

  return span.end + FADE > span.scroll + span.view ? span.end + FADE - span.view : span.scroll;
};

/** Scrolls only the strip to its pressed tab: scrollIntoView would scroll every ancestor too. */
const reveal = (strip: HTMLElement) => {
  const tab = strip.querySelector<HTMLElement>('[aria-pressed="true"]');

  if (tab === null) return;
  const box = strip.getBoundingClientRect();
  const at = tab.getBoundingClientRect();
  const start = at.left - box.left + strip.scrollLeft;

  strip.scrollLeft = revealScroll({
    start,
    end: start + at.width,
    scroll: strip.scrollLeft,
    view: box.width,
  });
};

export const OutputTabStrip = ({
  active,
  children,
}: {
  /** The shown tab's id, a Subagent's included: the strip reveals it when it changes. */
  readonly active: string;
  readonly children: ReactNode;
}) => {
  const strip = useRef<HTMLDivElement>(null);

  useEdgeFade(strip);

  useEffect(() => {
    if (strip.current !== null) reveal(strip.current);
  }, [active]);

  // A narrower pane can push the active tab out of view.
  useEffect(() => {
    const element = strip.current;

    if (element === null) return;
    const observer = new ResizeObserver(() => reveal(element));

    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={strip}
      className={cn(
        "flex h-full min-w-0 flex-1 [scrollbar-width:none] items-center gap-1 overflow-x-auto overflow-y-hidden pl-3 whitespace-nowrap *:shrink-0",
        EDGE_FADE
      )}
      data-testid="output-tab-strip"
    >
      {children}
    </div>
  );
};

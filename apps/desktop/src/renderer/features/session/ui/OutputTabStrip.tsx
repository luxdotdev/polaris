/**
 * Output's tab strip (ENG-1280): its tabs and the pane's trailing controls in one row that
 * scrolls sideways, never wraps or clips, fades at an edge with more past it, and keeps the
 * active tab in view.
 */
import { cn } from "@polaris/ui";
import { type ReactNode, useEffect, useRef } from "react";
import { EDGE_FADE, useEdgeFade } from "../../../shell/edgeFade.ts";

/** Scrolls the strip's pressed tab into view, if it isn't already. */
const reveal = (strip: HTMLElement) =>
  strip
    .querySelector<HTMLElement>('[aria-pressed="true"]')
    ?.scrollIntoView({ block: "nearest", inline: "nearest" });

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

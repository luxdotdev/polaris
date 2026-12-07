/**
 * Output's tab strip (ENG-1280): its tabs and the pane's trailing controls in one row that
 * scrolls sideways, never wraps or clips, fades at an edge with more past it, and keeps the
 * active tab in view.
 */
import { cn } from "@polaris/ui";
import { type ReactNode, useEffect, useRef } from "react";
import { EDGE_FADE, useEdgeFade } from "../../../shell/edgeFade.ts";

export const OutputTabStrip = ({
  on,
  children,
}: {
  /** The shown tab: the strip scrolls it into view when it changes. */
  readonly on: string | null;
  readonly children: ReactNode;
}) => {
  const strip = useRef<HTMLDivElement>(null);

  useEdgeFade(strip);

  useEffect(() => {
    strip.current
      ?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [on]);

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

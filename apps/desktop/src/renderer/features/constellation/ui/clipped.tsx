/** A line that truncates: its tooltip holds the whole text, on hover and on keyboard focus. */
import { Tooltip, TooltipContent, TooltipTrigger } from "@polaris/ui";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";

/** Whether the element hides some of its text, measured again as it or its text changes size. */
const useClipped = (text: string) => {
  const ref = useRef<HTMLElement>(null);
  const [clipped, setClipped] = useState(false);

  useLayoutEffect(() => {
    const line = ref.current;

    if (line === null) return;
    const measure = () => setClipped(line.scrollWidth > line.clientWidth);
    const observer = new ResizeObserver(measure);

    measure();
    observer.observe(line);

    return () => observer.disconnect();
  }, [text]);

  return { ref, clipped };
};

/** Tab moves the focus on from here rather than reaching the rail's "next that needs you". */
const keepTab = (event: KeyboardEvent) => {
  if (event.key === "Tab") event.stopPropagation();
};

/** `as` truncates `text`; while it does, the line is a tab stop, so the keyboard reads it whole. */
export const Clipped = ({
  as: Line,
  text,
  className,
  testId,
}: {
  readonly as: "h2" | "span";
  readonly text: string;
  readonly className: string;
  readonly testId?: string;
}) => {
  const { ref, clipped } = useClipped(text);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Line
          ref={(line: HTMLElement | null) => {
            ref.current = line;
          }}
          className={className}
          tabIndex={clipped ? 0 : undefined}
          onKeyDown={keepTab}
          data-testid={testId}
        >
          {text}
        </Line>
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
};

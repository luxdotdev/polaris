import type { ReactNode } from "react";

import { DitherField } from "./dither/field";

export interface NeedsYouStripProps {
  /** A 14px pixel glyph in the needs-you hue: the hand, or a secret's key. */
  readonly icon: ReactNode;
  readonly children: ReactNode;
  /** At the right: the step, the age or the time left. */
  readonly trailing?: ReactNode;
}

/**
 * The header of a card that waits on the user (DESIGN.md, Needs You inbox): the composer's dither
 * field in the needs-you hue. It blooms once as the card arrives, then rests: only Working loops.
 */
export const NeedsYouStrip = ({ icon, children, trailing }: NeedsYouStripProps) => (
  <div
    data-slot="needs-you-strip"
    className="border-needs-you/14 relative isolate flex h-10 shrink-0 items-center gap-2.5 overflow-clip border-b px-3.5"
  >
    <DitherField hue="needs-you" bloom="needs-you" className="-z-10" />
    {icon}
    <span className="text-caption text-text-strong min-w-0 truncate font-medium">{children}</span>
    <span className="flex-1" />
    {trailing}
  </div>
);

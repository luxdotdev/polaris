/**
 * The "pre-existing" label (ENG-1292): the recorded code was already in the checkout's baseline.
 * A label chip as the pull list's stack chip: a hairline pill in micro type, never a colour.
 */
import { cn } from "@polaris/ui";

export const PRE_EXISTING = "pre-existing";

export const PreExistingLabel = ({ className }: { readonly className?: string }) => (
  <span
    data-testid="pre-existing-label"
    title="The code was already in the checkout's baseline; a loop leaves it out once a second session or the lead agrees"
    className={cn(
      "border-hairline text-micro text-text-subtle inline-flex h-[18px] shrink-0 items-center rounded-full border px-1.5 font-medium whitespace-nowrap",
      className
    )}
  >
    {PRE_EXISTING}
  </span>
);

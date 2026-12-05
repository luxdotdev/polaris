/**
 * The sidebar's facets (Paper V1, V3): one row per value with what picking it would show. The
 * picked row is filled; picking it again clears it.
 */
import { cn } from "@polaris/ui";
import type { ReactNode } from "react";
import { KICKER } from "./bits.tsx";

export const FacetGroup = ({
  title,
  trailing,
  children,
}: {
  readonly title: string;
  readonly trailing?: ReactNode;
  readonly children: ReactNode;
}) => (
  <section aria-label={title} className="flex flex-col gap-0.5 pt-3">
    <div className="flex items-baseline px-2 pb-1">
      <h3 className={cn(KICKER, "flex-1")}>{title}</h3>
      {trailing}
    </div>
    {children}
  </section>
);

export const FacetRow = ({
  label,
  count,
  selected,
  onPick,
  lead,
  testId,
}: {
  readonly label: ReactNode;
  readonly count: number | null;
  readonly selected: boolean;
  readonly onPick: () => void;
  /** A fixed lane before the label (a Sweep's number, a runner's hue). */
  readonly lead?: ReactNode;
  readonly testId?: string;
}) => (
  <button
    type="button"
    aria-pressed={selected}
    data-testid={testId}
    onClick={onPick}
    className={cn(
      "text-body text-text-default hover:bg-fill-hover focus-visible:ring-starlight flex h-row w-full shrink-0 cursor-default items-center gap-2 rounded-full px-2.5 text-left outline-none focus-visible:ring-2",
      selected && "bg-fill-selected text-text-strong ring-hairline ring-1 ring-inset"
    )}
  >
    {lead}
    <span className="flex min-w-0 flex-1 items-center truncate">{label}</span>
    {count === null ? null : (
      <span className="text-micro text-text-subtle tabular shrink-0">{count}</span>
    )}
  </button>
);

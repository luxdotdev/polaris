/**
 * The range row (DESIGN.md, Traces → Profile, "Profile layout and scrubber"; Paper P1, P2): the
 * selected range ("41.2–118.6 s of 358 s"), "Show all 0" while it is narrowed, whether it is the
 * open trace's stretch, and the legend with each origin's share of the range. The legend wraps
 * to a second row when the card is too narrow for both.
 */
import type { FlameWindow } from "../../model/profile/flame.ts";
import { shareLabel } from "../../model/profile/labels.ts";
import type { Origin } from "../../model/profile/origin.ts";
import type { MsRange } from "../../model/profile/overlap.ts";
import { isWhole, totalLabel, windowLabel } from "../../model/profile/range.ts";
import { Pill } from "../span/parts.tsx";
import type { Palette } from "./flameDraw.ts";
import { Swatch } from "./HotFunctions.tsx";

const LEGEND: ReadonlyArray<readonly [Origin, string]> = [
  ["own", "Your code"],
  ["dependency", "Dependencies"],
  ["runtime", "Runtime"],
  ["idle", "Idle"],
];

/** One computed set of shares: self time per origin, and the range it was summed over. */
export interface LegendStats {
  readonly window: FlameWindow;
  readonly durationMs: number;
  readonly times: Readonly<Record<Origin, number>>;
}

/** Whether two ranges agree to the microsecond. */
const same = (a: FlameWindow, b: MsRange) =>
  Math.abs(a.from - b.from) < 1e-3 && Math.abs(a.to - b.to) < 1e-3;

export const RangeRow = ({
  window,
  total,
  legend,
  palette,
  mark,
  docked,
  onShowAll,
}: {
  readonly window: FlameWindow;
  readonly total: number;
  /** The shares, a beat behind a fast scrub: pending until they are the displayed range's. */
  readonly legend: LegendStats;
  readonly palette: Palette;
  readonly mark: MsRange | null;
  readonly docked: boolean;
  readonly onShowAll: () => void;
}) => {
  const pending = !same(window, legend.window);

  return (
    <div
      className={`px-panel flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 py-1.5 ${docked ? "min-h-[30px]" : "min-h-10"}`}
      data-testid="profile-range-row"
    >
      <span className="flex shrink-0 items-baseline gap-1.5 font-mono text-[12px] leading-4">
        <span className="text-text-strong font-medium" data-testid="profile-window">
          {windowLabel(window)}
        </span>
        <span className="text-text-subtle">{`of ${totalLabel(total)}`}</span>
      </span>
      {mark !== null && same(window, mark) ? (
        <span className="text-caption text-text-faint shrink-0">this trace's stretch</span>
      ) : null}
      {isWhole(window, total) ? null : (
        <Pill onClick={onShowAll} hint="0" testId="profile-show-all">
          Show all
        </Pill>
      )}
      <span className="min-w-0 flex-1 basis-0" />
      <ul
        className="flex flex-wrap items-center gap-x-3.5 gap-y-1"
        aria-label="Legend"
        aria-busy={pending}
        data-testid="legend"
      >
        {LEGEND.map(([origin, label]) => (
          <li key={origin} className="flex shrink-0 items-center gap-1.5" data-origin={origin}>
            <Swatch palette={palette} origin={origin} />
            <span className="text-caption text-text-subtle">{label}</span>
            <span
              className="text-text-faint font-mono text-[11px] leading-[14px]"
              data-testid="legend-share"
              data-pending={pending || undefined}
            >
              {pending ? "…" : shareLabel(legend.times[origin], legend.durationMs)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
};

/**
 * Hot functions (DESIGN.md, Traces → Profile; Paper P1, P2): the functions recomputed for the
 * selected range, by self time or total time, each with its origin's swatch, where it is (the path
 * clips before the name) and its share of the range. One in the checkout opens in the Editor.
 */
import type { ProfileDetail, ProfileFunction } from "@polaris/protocol";
import { cn } from "@polaris/ui";
import { opensInEditor, placeLabel, shareLabel } from "../../model/profile/labels.ts";
import type { Origin } from "../../model/profile/origin.ts";
import { windowLabel } from "../../model/profile/range.ts";
import { hotInRange, type RangeStats } from "../../model/profile/rangeStats.ts";
import { KICKER } from "../span/parts.tsx";
import { type Palette, swatchOf } from "./flameDraw.ts";

const SHOWN = 30;

export type HotBy = "self" | "total";

export const Swatch = ({
  palette,
  origin,
}: {
  readonly palette: Palette;
  readonly origin: Origin;
}) => (
  <span
    aria-hidden
    data-origin={origin}
    className="ring-text-strong/14 size-2 shrink-0 rounded-[2px] ring-1 ring-inset"
    style={{ backgroundColor: swatchOf(palette, origin) }}
  />
);

const Row = ({
  fn,
  ms,
  rangeMs,
  origin,
  palette,
  checkout,
  onOpen,
}: {
  readonly fn: ProfileFunction;
  readonly ms: number;
  readonly rangeMs: number;
  readonly origin: Origin;
  readonly palette: Palette;
  readonly checkout: string | null;
  readonly onOpen: (fn: ProfileFunction) => void;
}) => {
  const opens = opensInEditor(fn, checkout);
  const place = placeLabel(fn, checkout);

  const content = (
    <>
      <Swatch palette={palette} origin={origin} />
      <span
        className="text-code-inline text-text-default flex min-w-0 flex-1 gap-[1ch] font-mono"
        title={`${fn.name} ${place}`}
      >
        <span className="max-w-full shrink-0 truncate" data-testid="hot-function-name">
          {fn.name}
        </span>
        <span className="text-text-faint min-w-0 truncate">{place}</span>
      </span>
      <span className="text-code-inline text-text-subtle tabular w-10 shrink-0 text-right font-mono">
        {shareLabel(ms, rangeMs)}
      </span>
    </>
  );

  const row = "flex min-h-5 w-full items-center gap-2 rounded-control text-left";

  return opens ? (
    <button
      type="button"
      onClick={() => onOpen(fn)}
      title={`Open ${place} in the editor`}
      data-testid="hot-function"
      className={cn(
        row,
        "hover:bg-fill-hover focus-visible:ring-starlight cursor-default outline-none focus-visible:ring-2"
      )}
    >
      {content}
    </button>
  ) : (
    <div className={row} data-testid="hot-function">
      {content}
    </div>
  );
};

const Toggle = ({ by, onBy }: { readonly by: HotBy; readonly onBy: (by: HotBy) => void }) => (
  <div role="radiogroup" aria-label="Hot functions by" className="flex shrink-0 gap-0.5">
    {(["self", "total"] as const).map((option) => (
      <button
        key={option}
        type="button"
        role="radio"
        aria-checked={by === option}
        data-testid={`hot-by-${option}`}
        onClick={() => onBy(option)}
        className={cn(
          KICKER,
          "rounded-control focus-visible:ring-starlight h-[18px] cursor-default px-1.5 outline-none focus-visible:ring-2",
          by === option
            ? "bg-fill-hover text-text-default"
            : "text-text-faint hover:text-text-subtle"
        )}
      >
        {option}
      </button>
    ))}
  </div>
);

export const HotFunctions = ({
  detail,
  stats,
  origins,
  palette,
  by,
  onBy,
  checkout,
  onOpen,
  height,
}: {
  readonly detail: ProfileDetail;
  readonly stats: RangeStats;
  readonly origins: ReadonlyArray<Origin>;
  readonly palette: Palette;
  readonly by: HotBy;
  readonly onBy: (by: HotBy) => void;
  readonly checkout: string | null;
  readonly onOpen: (fn: ProfileFunction) => void;
  /** The docked flame chart's height; the main area's column fills the height it is given. */
  readonly height: number | null;
}) => {
  const times = by === "self" ? stats.selfMs : stats.totalMs;

  return (
    <section
      aria-label="Hot functions"
      className="flex min-h-0 w-[320px] shrink-0 flex-col gap-1"
      style={height === null ? undefined : { height }}
    >
      <div className="flex items-center gap-2 pb-1">
        <h3
          className={`${KICKER} text-text-faint min-w-0 flex-1 truncate font-medium`}
          data-testid="hot-functions-kicker"
        >
          {`Hot functions · ${windowLabel(stats.window)}`}
        </h3>
        <Toggle by={by} onBy={onBy} />
      </div>
      <div
        className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto"
        data-testid="hot-functions-scroll"
      >
        {hotInRange(stats, by, SHOWN).map((index) => {
          const fn = detail.hotFunctions[index];

          return fn === undefined ? null : (
            <Row
              key={index}
              fn={fn}
              ms={times[index] ?? 0}
              rangeMs={stats.durationMs}
              origin={origins[index] ?? "runtime"}
              palette={palette}
              checkout={checkout}
              onOpen={onOpen}
            />
          );
        })}
      </div>
    </section>
  );
};

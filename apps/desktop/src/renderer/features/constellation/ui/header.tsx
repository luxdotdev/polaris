/**
 * The tab's header (DESIGN.md, Header): the mark, the name, "led by this session · running" and
 * Stats; the progress strip on its own full-width row; the next thing that needs you as a chip.
 */
import { Button, cn, Input, Kbd, PixelHandIcon } from "@polaris/ui";
import type { RefObject } from "react";
import type { AttentionItem, ConstellationRecord, Filter, Rail, Segment } from "../model/index.ts";
import { StatsPopover } from "./stats.tsx";
import { ConstellationPicker, type PickerProps, pickerShows } from "./picker.tsx";
import { Clipped } from "./clipped.tsx";
import { ConstellationMark } from "./glyphs.tsx";
import { ProgressStrip } from "./strip.tsx";

export interface HeaderProps {
  readonly record: ConstellationRecord;
  readonly segments: ReadonlyArray<Segment>;
  readonly top: AttentionItem | null;
  readonly onJump: (item: AttentionItem) => void;
  readonly hostKey: string;
  readonly statsOpen: boolean;
  readonly onStatsOpen: (open: boolean) => void;
  /** "led by this session" when the Lead's own view, else "led by {title}". */
  readonly ledBy: string;
  /** The selector at the row's end; it hides itself with a single Constellation. */
  readonly picker: Omit<PickerProps, "shownId">;
  /** Unarchives the Lead of a leaderless Constellation; null while it has its Lead. */
  readonly onUnarchiveLead: (() => void) | null;
  /** The progress strip and Stats, from the tab's body view (`progressShown`). */
  readonly progress: boolean;
}

/** The least room the state, Stats and selector keep before the name truncates: 64px, 50px, 80px. */
const REST_MIN = {
  stats: { picker: "min-w-56", none: "min-w-32" },
  none: { picker: "min-w-40", none: "min-w-16" },
} as const;

export const Header = (props: HeaderProps) => {
  const { record, segments, top, onJump, ledBy } = props;
  const c = record.constellation;
  const empty = !props.progress;

  const restMin =
    REST_MIN[empty ? "none" : "stats"][pickerShows(props.picker.led, c.id) ? "picker" : "none"];

  const state = `${ledBy} · ${c.state}${c.tasks.length >= 100 ? ` · ${c.tasks.length} tasks` : ""}`;

  return (
    <div
      className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 pb-2"
      data-testid="constellation-header"
    >
      {/* The title row: the name keeps its width until the rest is at its least; both show in full on hover or focus. */}
      <span
        className="flex min-w-0 basis-full items-center gap-3"
        data-testid="constellation-title"
      >
        <ConstellationMark />
        <Clipped
          as="h2"
          text={c.name}
          className="text-heading-sm text-text-strong min-w-12 shrink truncate"
        />
        <span className={cn("flex flex-1 basis-0 items-center gap-3", restMin)}>
          <Clipped
            as="span"
            text={state}
            className="text-body text-text-subtle min-w-16 shrink-[100] truncate"
            testId="constellation-state"
          />
          <span className="ml-auto flex min-w-0 shrink items-center gap-3">
            {empty ? null : (
              <StatsPopover
                hostKey={props.hostKey}
                record={record}
                open={props.statsOpen}
                onOpenChange={props.onStatsOpen}
              />
            )}
            <ConstellationPicker {...props.picker} shownId={c.id} />
          </span>
        </span>
      </span>
      {empty || segments.length === 0 ? null : (
        <span className="flex min-w-0 basis-full items-center" data-testid="constellation-strip">
          <ProgressStrip segments={segments} fill />
        </span>
      )}
      {props.onUnarchiveLead === null ? null : (
        <span
          role="status"
          className="flex min-w-0 basis-full items-center gap-3"
          data-testid="constellation-leaderless"
        >
          <span className="text-body text-text-default min-w-0 flex-1">
            Leaderless · its lead is archived, so claims wait
          </span>
          <Button
            size="sm"
            variant="secondary"
            className="shrink-0"
            onClick={props.onUnarchiveLead}
          >
            Unarchive lead
          </Button>
        </span>
      )}
      {top === null ? null : (
        <span className="flex basis-full justify-end">
          <button
            type="button"
            onClick={() => onJump(top)}
            className="bg-needs-you-fill text-needs-you-text text-caption rounded-control flex h-7 max-w-full min-w-0 cursor-default items-center gap-1.5 px-2.5 font-medium"
            data-testid="constellation-attention"
          >
            <PixelHandIcon size={12} className="text-needs-you shrink-0" />
            <span className="truncate">{top.text}</span>
            <Kbd variant="plain" className="text-needs-you-text/70">
              tab
            </Kbd>
          </button>
        </span>
      )}
    </div>
  );
};

const FILTERS: ReadonlyArray<readonly [Filter, string, string]> = [
  ["all", "All", "text-text-subtle"],
  ["needs-you", "Needs you", "text-needs-you-text"],
  ["review", "In review", "text-text-subtle"],
  ["working", "Working", "text-text-subtle"],
  ["done", "Done", "text-accepted-text"],
];

/** Large Constellations: filter chips with counts in their state colour, and "Filter tasks /". */
export const Filters = ({
  rail,
  filter,
  query,
  onFilter,
  onQuery,
  inputRef,
}: {
  readonly rail: Rail;
  readonly filter: Filter;
  readonly query: string;
  readonly onFilter: (f: Filter) => void;
  readonly onQuery: (q: string) => void;
  readonly inputRef: RefObject<HTMLInputElement | null>;
}) => (
  <div
    className="flex shrink-0 items-center gap-1 overflow-hidden px-4 pb-2"
    role="toolbar"
    aria-label="Filter tasks"
  >
    {FILTERS.map(([value, label, tone]) => (
      <button
        key={value}
        type="button"
        aria-pressed={filter === value}
        onClick={() => onFilter(value)}
        className={cn(
          "text-label rounded-control flex h-7 shrink-0 cursor-default items-center gap-1.5 px-2 whitespace-nowrap",
          filter === value
            ? "bg-fill-selected text-text-strong"
            : "text-text-default hover:bg-fill-hover"
        )}
      >
        {label}
        <span className={cn("tabular", tone)}>{rail.counts[value]}</span>
      </button>
    ))}
    <span className="flex-1" />
    <div className="relative w-44 min-w-24 shrink">
      <Input
        ref={inputRef}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        placeholder="Filter tasks"
        aria-label="Filter tasks"
        className="h-7 pr-7"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            onQuery("");
            e.currentTarget.blur();
          }
        }}
      />
      <Kbd variant="plain" className="absolute top-1.5 right-2">
        /
      </Kbd>
    </div>
  </div>
);

/** The foot row: move, focus, fold, next that needs you, and the row's own key. */
/** A row's own keys, each a keycap and what it does. */
export type RowKeys = ReadonlyArray<readonly [key: string, label: string]>;

export const KeyHints = ({
  last,
  loops = false,
  enter = "focus",
}: {
  readonly last: RowKeys;
  /** What ↵ does: a Navigator's opens the Task's Logbook. */
  readonly enter?: string;
  /** The rail has a Loop: `[` and `]` step its Rounds. */
  readonly loops?: boolean;
}) => (
  // One line in a narrow panel: fold, preview and tab give way first, nothing wraps.
  <div className="text-caption text-text-subtle border-hairline flex h-9 shrink-0 items-center gap-5 overflow-hidden border-t px-4 whitespace-nowrap *:shrink-0">
    <span>
      <Kbd variant="plain">↑↓</Kbd> move
    </span>
    <span>
      <Kbd variant="plain">↵</Kbd> {enter}
    </span>
    <span className="@max-[29rem]:hidden">
      <Kbd variant="plain">space</Kbd> preview
    </span>
    <span className="@max-[35rem]:hidden">
      <Kbd variant="plain">← →</Kbd> fold
    </span>
    <span className="@max-[46rem]:hidden">
      <Kbd variant="plain">tab</Kbd> next that needs you
    </span>
    {last.map(([key, label]) => (
      <span key={key}>
        <Kbd variant="plain">{key}</Kbd> {label}
      </span>
    ))}
    {loops ? (
      <span className="@max-[57rem]:hidden">
        <Kbd variant="plain">[ ]</Kbd> earlier or later round
      </span>
    ) : null}
  </div>
);
